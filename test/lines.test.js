// -----------------------------------------------------------------------------
// The network status (trams, buses), from the GTFS-Realtime service alerts.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAlert,
  clearLineStatusMemory,
  fetchLineStatus,
  FUTURE_FEED_SECONDS,
  isActive,
  LINE_STATUS,
  parseAlerts,
  pickText,
  UNTRUSTED_HEADER_READS,
} from '../src/api/lines.js';
import { ApiError } from '../src/api/client.js';
import { decodeAlerts } from '../src/api/gtfsRealtime.js';
import { boundMessage, flattenText, MAX_MESSAGE } from '../src/api/text.js';
import { normalizeConfig } from '../src/config.js';
import { NETWORK } from '../src/network.js';
import { ALERTS, alertsFeed, forgetAll, lineAlert } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

const NOW_MS = 1_760_100_000_000;
const NOW = NOW_MS / 1000;

/** Each line of the device: its status and its message. */
const shown = (status) =>
  Object.fromEntries(status.lines.map((line) => [line.id, [line.status, line.message]]));
const read = (alerts, language = 'en') =>
  shown(parseAlerts(decodeAlerts(alertsFeed(alerts, NOW)), { language, now: NOW_MS }));
const entities = (...informedEntities) => ({ informedEntities });
const { NORMAL, NOTICE, DISRUPTED, UNKNOWN } = LINE_STATUS;

beforeEach(() => forgetAll());
afterEach(() => restoreFetch());

test('no alert: the trams and the buses run normally', () => {
  assert.deepEqual(read([]), { tram: [NORMAL, ''], bus: [NORMAL, ''] });
});

test('an alert counts for the kind of the lines it names, their numbers in front', () => {
  assert.deepEqual(read([lineAlert('tram')]), {
    tram: [DISRUPTED, '3: Tramwaje nie kursują.'],
    bus: [NORMAL, ''],
  });
  // As seen on 2026-12-30: a stop of the 101 moved.
  const moved = lineAlert('bus', 'Zmiana lokalizacji przystanku', {
    effect: 9,
    severity: undefined,
    ...entities({ routeId: '101' }),
  });
  assert.deepEqual(read([moved]).bus, [NOTICE, '101: Zmiana lokalizacji przystanku']);
  // Lines of both kinds: each reads its own numbers.
  const both = lineAlert('bus', 'Remont.', entities({ routeId: '75' }, { routeId: '3' }));
  assert.deepEqual(read([both]), {
    tram: [DISRUPTED, '3: Remont.'],
    bus: [DISRUPTED, '75: Remont.'],
  });
});

test('the numbers are not written twice, nor without end', () => {
  const bus = (text, ...routes) =>
    read([lineAlert('bus', text, entities(...routes.map((routeId) => ({ routeId }))))]).bus[1];
  assert.equal(bus('Linia 75 nie kursuje.', '75'), 'Linia 75 nie kursuje.');
  // "175" does not name the 75.
  assert.equal(bus('Przystanek 175', '75'), '75: Przystanek 175');
  assert.equal(
    bus('Objazd.', '87', '75', '53', '60', '61', '67', '86', '75'),
    '53, 60, 61, 67, 75, 86…: Objazd.',
  );
});

test('an alert that names no known line counts for both, never dropped', () => {
  for (const extra of [
    entities(),
    entities({ agencyId: '1' }),
    entities({ routeId: '9999' }),
    entities({ routeType: 1 }),
    // The agency named next to one trip: everybody all the same.
    entities({ agencyId: '1' }, { routeId: '3', trip: { tripId: 'x' } }),
  ]) {
    const status = read([lineAlert('bus', 'Strajk.', extra)]);
    assert.equal(status.tram[0], DISRUPTED, JSON.stringify(extra));
    assert.equal(status.bus[0], DISRUPTED, JSON.stringify(extra));
  }
  // The kind of vehicle alone is enough, basic or extended.
  for (const [routeType, id, routeId] of [
    [0, 'tram'],
    [900, 'tram'],
    [3, 'bus'],
    [702, 'bus'],
    // A line opened since the table was written, its kind told.
    [3, 'bus', '9999'],
  ]) {
    const status = read([lineAlert('bus', 'Strajk.', entities({ routeType, routeId }))]);
    for (const line of ['tram', 'bus']) {
      assert.equal(status[line][0], line === id ? DISRUPTED : NORMAL, `${routeType} ${line}`);
    }
  }
});

test('an alert naming stops or trips only is a notice, never a disruption', () => {
  const only = read([lineAlert('bus', 'Przystanek nieczynny', entities({ stopId: '11511' }))]);
  assert.deepEqual(only.bus, [NOTICE, 'Przystanek nieczynny']);
  assert.equal(only.tram[0], NOTICE);
  const trip = read([lineAlert('bus', 'Kurs odwołany', entities({ trip: { tripId: 'x' } }))]);
  assert.equal(trip.bus[0], NOTICE);
  // A line named with the stop: the effect decides, for that line only.
  const line = read([lineAlert('bus', 'Objazd', entities({ routeId: '75' }, { stopId: '11511' }))]);
  assert.equal(line.bus[0], DISRUPTED);
  assert.equal(line.tram[0], NORMAL);
});

test('an alert about one trip of a line is a notice for that line', () => {
  const trip = (routeId) => ({ routeId, trip: { tripId: 'x' } });
  const status = read([lineAlert('bus', 'Kurs odwołany', entities(trip('75')))]);
  assert.deepEqual(status, { tram: [NORMAL, ''], bus: [NOTICE, '75: Kurs odwołany'] });
  // The agency next to a line is a detail of it.
  const line = read([lineAlert('bus', 'Awaria', entities({ routeId: '75' }, { agencyId: '1' }))]);
  assert.deepEqual([line.tram[0], line.bus[0]], [NORMAL, DISRUPTED]);
  // With its agency in the same entity: still that trip alone.
  const agency = entities({ agencyId: '1', trip: { tripId: 'x' } });
  assert.equal(read([lineAlert('bus', 'Kurs odwołany', agency)]).bus[0], NOTICE);
  // One trip of the tram 3, and the whole line 75: each its status.
  const both = read([lineAlert('bus', 'Awaria', entities(trip('3'), { routeId: '75' }))]);
  assert.deepEqual([both.tram[0], both.bus[0]], [NOTICE, DISRUPTED]);
  // The line as a whole and one of its trips: the line.
  for (const pair of [
    [trip('75'), { routeId: '75' }],
    [{ routeId: '75' }, trip('75')],
  ]) {
    assert.equal(read([lineAlert('bus', 'Awaria', entities(...pair))]).bus[0], DISRUPTED);
  }
});

test('an alert about some stops of a line is a notice for that line', () => {
  const closed = (...list) => read([lineAlert('tram', 'Przystanek nieczynny', entities(...list))]);
  const notice = { tram: [NOTICE, '3: Przystanek nieczynny'], bus: [NORMAL, ''] };
  assert.deepEqual(closed({ routeId: '3', stopId: '11511' }), notice);
  assert.deepEqual(
    closed({ routeId: '3', stopId: '11511' }, { routeId: '3', stopId: '11512' }),
    notice,
  );
  assert.equal(closed({ routeType: 0, stopId: '11511' }).tram[0], NOTICE);
  // The line as a whole and one of its stops: the line.
  for (const pair of [
    [{ routeId: '3', stopId: '11511' }, { routeId: '3' }],
    [{ routeId: '3' }, { routeId: '3', stopId: '11511' }],
  ]) {
    assert.equal(closed(...pair).tram[0], DISRUPTED);
  }
});

test('an alert about a train is a notice, never a disruption of the trams and buses', () => {
  for (const entity of [
    { routeType: 2 },
    { routeType: 109 },
    { routeId: 'S1' },
    { routeId: '9999', routeType: 2 },
  ]) {
    const status = read([lineAlert('bus', 'Pociągi nie kursują', entities(entity))]);
    assert.equal(status.tram[0], NOTICE, JSON.stringify(entity));
    assert.equal(status.bus[0], NOTICE, JSON.stringify(entity));
  }
  // Next to a tram line: the trams are disrupted, the buses told.
  const mixed = read([lineAlert('tram', 'Awaria', entities({ routeId: 'S1' }, { routeId: '3' }))]);
  assert.deepEqual(mixed, { tram: [DISRUPTED, '3, S1: Awaria'], bus: [NOTICE, 'S1: Awaria'] });
});

test('accessibility, no-effect and future alerts leave the network running', () => {
  const status = read([
    lineAlert('tram', 'Winda nieczynna', { effect: 11 }),
    lineAlert('bus', 'Informacja', { effect: 10, severity: 4 }),
    lineAlert('tram', 'Remont', { activePeriods: [{ start: NOW + 86_400 }] }),
    lineAlert('tram', 'Koniec', { activePeriods: [{ end: NOW - 1 }] }),
  ]);
  assert.deepEqual(status, { tram: [NORMAL, ''], bus: [NORMAL, ''] });
});

test('the worst status wins, with the messages of that status, each once', () => {
  const status = read([
    lineAlert('tram', 'Zmiana trasy.', { effect: 6, severity: 1 }),
    lineAlert('tram', 'Tramwaje nie kursują.'),
    lineAlert('tram', 'Tramwaje nie kursują.'),
    lineAlert('tram', 'Opóźnienia.', { effect: 3 }),
  ]);
  assert.deepEqual(status.tram, [DISRUPTED, '3: Tramwaje nie kursują. · 3: Opóźnienia.']);
});

test('helpers: languages, periods, effects', () => {
  const texts = [
    { text: 'Dzień dobry', language: 'pl' },
    { text: 'Hello &#34;you&#34;', language: 'en' },
  ];
  // No French in the feed: English, else whatever there is.
  assert.equal(pickText(texts, 'fr'), 'Hello "you"');
  assert.equal(pickText([{ text: 'Tylko' }], 'fr'), 'Tylko');
  assert.equal(pickText(undefined, 'fr'), '');
  assert.equal(isActive({ activePeriods: [] }, NOW), true);
  assert.equal(isActive({ activePeriods: [{ start: NOW - 10 }] }, NOW), true);
  assert.equal(isActive({ activePeriods: [{ end: NOW - 10 }] }, NOW), false);
  assert.equal(classifyAlert({ effect: 2 }), DISRUPTED);
  assert.equal(classifyAlert({ effect: 3 }), DISRUPTED);
  assert.equal(classifyAlert({ effect: 7, severity: 4 }), DISRUPTED);
  assert.equal(classifyAlert({ effect: 4 }), NOTICE);
});

test('a text is read as one line of plain text, whatever its length', () => {
  assert.equal(
    flattenText('<p>Linia&nbsp;52: <b>objazd</b></p><p>przez Bramę &amp; Port&#8230;</p>'),
    'Linia 52: objazd przez Bramę & Port…',
  );
  assert.equal(flattenText('a<br/>b &#x2019; &unknown; 3 < 4 &#0;'), 'a b ’ &unknown; 3 < 4 &#0;');
  const started = performance.now();
  assert.equal(flattenText(' '.repeat(200_000)), '');
  assert.equal(flattenText('<'.repeat(200_000)).length, 20_000);
  assert.ok(performance.now() - started < 1_000, 'quadratic regex');
  const long = boundMessage(Array.from({ length: 4000 }, (_, i) => `word${i}`).join(' '));
  assert.ok(long.length <= MAX_MESSAGE && long.length > MAX_MESSAGE - 20);
  assert.match(long, /word\d+…$/);
  assert.equal(boundMessage('x'.repeat(MAX_MESSAGE)), 'x'.repeat(MAX_MESSAGE));
  assert.equal(boundMessage('x'.repeat(MAX_MESSAGE + 1)).length, MAX_MESSAGE);
});

test('the status is read from the open alerts feed', async () => {
  const calls = stubFetch({ [ALERTS]: alertsFeed([lineAlert('tram')], NOW) });
  const status = await fetchLineStatus(normalizeConfig(), { now: NOW_MS });
  assert.equal(shown(status).tram[0], DISRUPTED);
  assert.deepEqual(
    calls.map((call) => call.url),
    [NETWORK.alerts.url],
  );
});

test('a feed that cannot be told from "no alert" is refused, with a message', async () => {
  for (const body of [
    new Uint8Array(0),
    alertsFeed([], 0),
    alertsFeed([lineAlert('tram')], NOW).slice(0, -5),
    '<html>Przerwa techniczna</html>',
  ]) {
    forgetAll();
    stubFetch({ [ALERTS]: body });
    await assert.rejects(
      fetchLineStatus(normalizeConfig(), { now: NOW_MS }),
      (err) => err instanceof ApiError && /unreadable/.test(err.userMessage.en),
    );
  }
});

test('an empty alerts feed is named as such in the logs', async () => {
  stubFetch({ [ALERTS]: new Uint8Array(0) });
  await assert.rejects(fetchLineStatus(normalizeConfig(), { now: NOW_MS }), /empty alerts feed/);
});

test('an untrusted header says why on every line, then fails after 3 reads in a row', async () => {
  const config = normalizeConfig({ language: 'fr' });
  const readAt = (header) => {
    stubFetch({ [ALERTS]: alertsFeed([lineAlert('tram')], header) });
    return fetchLineStatus(config, { now: NOW_MS });
  };
  const old = NOW - 40 * 60;
  assert.equal(UNTRUSTED_HEADER_READS, 3);
  for (const line of (await readAt(old)).lines) {
    assert.equal(line.status, UNKNOWN);
    assert.match(line.message, /plus mises à jour depuis 40 min/);
  }
  const ahead = await readAt(NOW + 20 * 60);
  assert.match(ahead.lines[0].message, /datées de 20 min dans le futur/);
  await assert.rejects(readAt(old), (err) => {
    assert.match(err.userMessage.en, /not been updated for 40 min/);
    return err instanceof ApiError;
  });
  // A good header resets the count; so does a configuration change.
  assert.equal(shown(await readAt(NOW - 60)).tram[0], DISRUPTED);
  await readAt(old);
  await readAt(old);
  clearLineStatusMemory();
  assert.equal((await readAt(old)).lines[0].status, UNKNOWN);
  // The exact limits.
  clearLineStatusMemory();
  const { staleSeconds } = NETWORK.alerts;
  assert.equal(shown(await readAt(NOW - staleSeconds)).tram[0], DISRUPTED);
  assert.equal(shown(await readAt(NOW - staleSeconds - 1)).tram[0], UNKNOWN);
  assert.equal(shown(await readAt(NOW + FUTURE_FEED_SECONDS)).tram[0], DISRUPTED);
  assert.equal(shown(await readAt(NOW + FUTURE_FEED_SECONDS + 1)).tram[0], UNKNOWN);
});
