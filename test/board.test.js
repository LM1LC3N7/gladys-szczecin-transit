// -----------------------------------------------------------------------------
// The departure board of a stop (src/api/board.js).
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOARD_LIMIT,
  BOARD_MAX_AGE_MS,
  DEAD_BOARD_SECONDS,
  DEPARTING_GRACE_SECONDS,
  describeStop,
  fetchDepartures,
  FILTERED_BOARD_LIMIT,
  formatRoutes,
  lastListed,
  FUTURE_BOARD_SECONDS,
  MAX_DELAY_SECONDS,
  MIN_DELAY_SECONDS,
  parseBoard,
  WHOLE_MAX_AGE_MS,
  WHOLE_RECHECK_MS,
} from '../src/api/board.js';
import { ApiError } from '../src/api/client.js';
import { clearPauses } from '../src/api/http.js';
import { normalizeConfig, parseStopEntry } from '../src/config.js';
import {
  board,
  boardAnswer,
  forgetAll,
  liveBoards,
  UNKNOWN_STOP,
  whole,
} from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

const NOW = Date.UTC(2026, 11, 30, 12);
const config = normalizeConfig({ max_departures: 3 });

/** Read a stop at `now`, `mono` ms on the monotonic clock. */
const read = (entry = '11511', { now = NOW, mono = 0, cfg = config } = {}) =>
  fetchDepartures(cfg, parseStopEntry(entry), { now, mono });
const minutes = ({ departures }) => departures.map((departure) => departure.minutes);
/** A full board of `count` departures of the 75, `step` minutes apart. */
const busy = (count, step = 0.5) =>
  Array.from({ length: count }, (_, index) => ({ minutes: 1 + index * step }));

beforeEach(() => forgetAll());
afterEach(() => restoreFetch());

test('a board: the line, the direction, the estimated time, the delay', async () => {
  const calls = stubFetch({
    [board('11511')]: boardAnswer(NOW, [
      { minutes: 3.5, delay: 90 },
      { minutes: 11, delay: null, line: '101', headsign: 'Police Rynek' },
    ]),
  });
  const { departures, message } = await read();
  assert.equal(message, '');
  assert.deepEqual(
    departures.map(({ tripId, time, ...rest }) => {
      assert.ok(tripId);
      return { ...rest, at: time - NOW / 1000 };
    }),
    [
      {
        route: '75',
        headsign: 'Osiedle Zawadzkiego',
        minutes: 3,
        delaySeconds: 90,
        realtime: true,
        onDemand: false,
        gone: false,
        at: 210,
      },
      {
        route: '101',
        headsign: 'Police Rynek',
        minutes: 11,
        delaySeconds: undefined,
        realtime: false,
        onDemand: false,
        gone: false,
        at: 660,
      },
    ],
  );
  assert.equal(
    calls[0].url,
    `https://www.zditm.szczecin.pl/api/v2/departure-boards/11511?limit=${BOARD_LIMIT}`,
  );
  // The operator asks for the name of the application.
  assert.match(calls[0].headers['User-Agent'], /^gladys-szczecin-transit\//);
  // A board that is not full holds all there is: nothing more is asked.
  assert.equal(calls.length, 1);
});

test('two buses of one line at the same minute are two departures; one listed twice is one', async () => {
  stubFetch({
    [board('11511')]: boardAnswer(NOW, [
      // As seen at 60526: two duties of the 73, the same id on both.
      { minutes: 6, line: '73', service: '073-01', gtfsId: 5 },
      { minutes: 6, line: '73', service: '073-04', gtfsId: 5 },
      // The same run under two ids.
      { minutes: 9, line: '73', service: '073-02', gtfsId: 6 },
      { minutes: 9, line: '73', service: '073-02', gtfsId: 7 },
    ]),
  });
  assert.deepEqual(minutes(await read()), [6, 6, 9]);
});

test('the identity of a departure does not follow gtfs_id nor its delay', async () => {
  const at = async (options) => {
    forgetAll();
    stubFetch({ [board('11511')]: boardAnswer(NOW, [{ service: '075-05', ...options }]) });
    return (await read()).departures[0].tripId;
  };
  const first = await at({ minutes: 5, delay: 0, gtfsId: 496968 });
  assert.equal(await at({ minutes: 7, delay: 120, gtfsId: 496970 }), first);
  // The same duty, a later run: another departure.
  assert.notEqual(await at({ minutes: 65, delay: 0, gtfsId: 496968 }), first);
});

test('canceled departures are left out, the others come soonest first', async () => {
  stubFetch({
    [board('11511')]: boardAnswer(NOW, [
      { minutes: 9 },
      { minutes: 2, canceled: true },
      { minutes: 4 },
    ]),
  });
  assert.deepEqual(minutes(await read()), [4, 9]);
});

test('a departure of the past is a bus gone, unless it is said to be at the stop', async () => {
  const seconds = (value) => value / 60;
  stubFetch({
    [board('11511')]: boardAnswer(NOW, [
      { minutes: seconds(-31) },
      { minutes: seconds(-29) },
      { minutes: -4, departing: true },
      { minutes: seconds(-DEPARTING_GRACE_SECONDS - 1), departing: true },
    ]),
  });
  const { departures } = await read();
  assert.deepEqual(
    departures.map(({ time }) => time - NOW / 1000),
    [-240, -29],
  );
  assert.deepEqual(minutes({ departures }), [0, 0]);
  // Said to be at the stop, however late; past its time without a word.
  assert.deepEqual(
    departures.map(({ gone }) => gone),
    [false, true],
  );
});

test('an estimate too far from the schedule is not believed: the scheduled time', async () => {
  stubFetch({
    [board('11511')]: boardAnswer(NOW, [
      { minutes: 130, delay: MAX_DELAY_SECONDS },
      { minutes: 135, delay: MAX_DELAY_SECONDS + 60 },
      { minutes: 5, delay: MIN_DELAY_SECONDS },
      { minutes: 5, delay: MIN_DELAY_SECONDS - 60 },
    ]),
  });
  const { departures } = await read();
  assert.deepEqual(
    departures.map((d) => [d.minutes, d.realtime]),
    [
      [5, true],
      [14, false],
      [21, false],
      [130, true],
    ],
  );
});

test('a route filter asks for a longer board and keeps those lines only', async () => {
  const calls = stubFetch({
    [board('11511')]: boardAnswer(NOW, [{ line: '75' }, { line: 'B', minutes: 8 }]),
  });
  // However the line was typed.
  const { departures } = await read('11511@b');
  assert.deepEqual(
    departures.map(({ route }) => route),
    ['B'],
  );
  assert.ok(calls[0].url.endsWith(`limit=${FILTERED_BOARD_LIMIT}`));
});

test('a full board without the line: the next 22 hours are read, once for a while', async () => {
  const night = { minutes: 300, line: '523', delay: null };
  const calls = stubFetch({
    [whole('11511')]: boardAnswer(NOW, [...busy(FILTERED_BOARD_LIMIT), night]),
    [board('11511')]: boardAnswer(NOW, busy(FILTERED_BOARD_LIMIT)),
  });
  assert.deepEqual(minutes(await read('11511@523')), [300]);
  assert.equal(calls.length, 2);
  // Later: the short board again, not the long one.
  const later = { now: NOW + 60_000, mono: 60_000 };
  assert.deepEqual(minutes(await read('11511@523', later)), [299]);
  assert.equal(calls.length, 3);
  assert.ok(!calls[2].url.endsWith('limit=0'));
  // Until it is too old.
  await read('11511@523', { mono: WHOLE_MAX_AGE_MS });
  assert.ok(calls.at(-1).url.endsWith('limit=0'));
});

test('the short board completed by the long one: no departure twice', async () => {
  const last = 1 + (FILTERED_BOARD_LIMIT - 1) * 0.5;
  const short = busy(FILTERED_BOARD_LIMIT);
  short[4] = { minutes: 3, line: '3', service: 'same', delay: 0 };
  stubFetch({
    [whole('11511')]: boardAnswer(NOW, [
      // The same tram, thought to be 40 minutes late when that one was read.
      { minutes: 43, line: '3', service: 'same', delay: 2400 },
      { minutes: last, line: '3', service: 'edge' },
      { minutes: 50, line: '3', service: 'next' },
    ]),
    [board('11511')]: boardAnswer(NOW, short),
  });
  // The one of the very minute the short board stops at is kept: a full board
  // may cut between two departures of one minute.
  assert.deepEqual(minutes(await read('11511@3')), [3, Math.floor(last), 50]);
});

/**
 * A busy stop (the 75 every minute) and the last 84 of the day, `first` minutes
 * from the start; `late(minute)` is what is announced of it: a delay in minutes, or
 * null once withdrawn. Reads each minute; answers what each read shows.
 */
async function follow84(late, { until = 12, first = 52.2, failing = () => false, calls } = {}) {
  const clock = { now: NOW };
  const minute = () => (clock.now - NOW) / 60_000;
  const server = liveBoards(clock, () => {
    const delay = late(minute());
    return [
      ...Array.from({ length: 200 }, (_, index) => ({
        at: NOW + (index + 0.5) * 60_000,
        service: `75-${index}`,
      })),
      ...(delay === null
        ? []
        : [{ at: NOW + (first + delay) * 60_000, delay: delay * 60, line: '84', service: '84' }]),
    ];
  });
  const sent = stubFetch({
    [whole('11511')]: (url) => (failing(minute()) ? { status: 503, body: '' } : server(url)),
    [board('11511')]: server,
  });
  const shown = [];
  for (; minute() <= until; clock.now += 60_000) {
    const { departures } = await read('11511@84', { now: clock.now, mono: clock.now - NOW });
    shown.push(departures.map((one) => `${one.realtime ? '' : '~'}${one.minutes}`).join());
  }
  calls?.push(...sent);
  return shown;
}
const heavyReads = (calls) => calls.filter(({ url }) => url.endsWith('limit=0')).length;

test('a rare bus put off after the 22 hours were read never disappears', async () => {
  const calls = [];
  const shown = await follow84((minute) => (minute < 2 ? 0 : 5), { calls });
  assert.deepEqual(shown, [
    '52',
    '51',
    '50',
    '54',
    '53',
    '52',
    '51',
    '50',
    '49',
    '48',
    '47',
    '46',
    '45',
  ]);
  // Once more only: the reading that found it late.
  assert.equal(heavyReads(calls), 2);
});

test('the 22 hours not read again: the late bus stays, as a scheduled time', async () => {
  // An hour late: gone from the short board for as long as the old board is kept.
  const late = (minute) => (minute < 2 ? 0 : 60);
  const failing = (minute) => minute > 0;
  const shown = await follow84(late, { failing, until: 14 });
  assert.deepEqual(shown.slice(0, 3), ['52', '51', '50']);
  for (const one of shown.slice(3)) assert.match(one, /^~49$/, shown.join(' | '));
});

test('a bus put off when it was about to come stays after its first time too', async () => {
  const late = (minute) => (minute < 2 ? 0 : 60);
  const failing = (minute) => minute > 0;
  const shown = await follow84(late, { failing, first: 6.2, until: 14 });
  assert.deepEqual(shown.slice(0, 2), ['6', '5']);
  for (const one of shown.slice(2)) assert.match(one, /^~49$/, shown.join(' | '));
});

test('a doubt is read again after two minutes at most, not at each refresh', async () => {
  // Later and later: every new board is soon wrong again.
  const calls = [];
  const shown = await follow84((minute) => minute * 2, { calls });
  assert.ok(
    shown.every((one) => one !== ''),
    shown.join(' | '),
  );
  assert.ok(heavyReads(calls) <= 1 + (12 * 60_000) / WHOLE_RECHECK_MS, String(heavyReads(calls)));
});

test('a rare bus withdrawn is "no departure" once the 22 hours were read again', async () => {
  const shown = await follow84((minute) => (minute < 2 ? 0 : null), { until: 6 });
  assert.deepEqual(shown, ['52', '51', '50', '', '', '', '']);
});

test('a rare bus gone a little early does not come back, nor costs a heavy read', async () => {
  const at = (minute) => ({ now: NOW + minute * 60_000, mono: minute * 60_000 });
  const others = (minute) => busy(FILTERED_BOARD_LIMIT).map((one) => ({ ...one, delay: minute }));
  const answers = (minute, short, long) => {
    const { now } = at(minute);
    return stubFetch({
      [whole('11511')]: boardAnswer(now, long),
      [board('11511')]: boardAnswer(now, short),
    });
  };
  const bus = (minutes) => ({ minutes, line: '84', service: '84' });
  answers(0, [bus(2.9), ...others(0).slice(1)], [bus(2.9)]);
  assert.deepEqual(minutes(await read('11511@84', at(0))), [2]);
  answers(2, [bus(0.9), ...others(2).slice(1)], []);
  assert.deepEqual(minutes(await read('11511@84', at(2))), [0]);
  const calls = answers(2.5, others(2.5), []);
  assert.deepEqual(minutes(await read('11511@84', at(2.5))), []);
  assert.equal(heavyReads(calls), 0);
});

test('a board of 22 hours read with the short one is right, one kept is in doubt', async () => {
  const at = (minute) => ({ now: NOW + minute * 60_000, mono: minute * 60_000 });
  const own = [{ minutes: 20.2, line: '84', service: 'own' }];
  const calls = stubFetch({
    // Never listed by the short board, whatever is asked again.
    [whole('11511')]: boardAnswer(NOW, [{ minutes: 10.2, line: '84', service: 'other' }]),
    [board('11511')]: () =>
      boardAnswer(NOW + calls.length, [...busy(FILTERED_BOARD_LIMIT - 1), ...own], {
        updated: NOW + (calls.length - 1) * 60_000,
      }),
  });
  const shown = async (minute) =>
    (await read('11511@84', at(minute))).departures.map((one) => [one.minutes, one.realtime]);
  // Soonest first, whichever board it comes from.
  assert.deepEqual(await shown(0), [
    [10, true],
    [20, true],
  ]);
  // A minute later the kept one is contradicted: the end of the short board.
  assert.deepEqual(await shown(1), [
    [19, true],
    [24, false],
  ]);
  assert.equal(heavyReads(calls), 1);
  await shown(2);
  assert.equal(heavyReads(calls), 2);
});

test('what the kept board of 22 hours says is only doubted for a bus still awaited', async () => {
  const at = (minute) => ({ now: NOW + minute * 60_000, mono: minute * 60_000 });
  const short = busy(FILTERED_BOARD_LIMIT);
  const end = short.at(-1).minutes;
  const answers = (minute, long) =>
    stubFetch({
      [whole('11511')]: boardAnswer(at(minute).now, long),
      [board('11511')]: boardAnswer(
        at(minute).now,
        short.map((one) => ({ ...one, minutes: one.minutes - minute })),
      ),
    });
  answers(0, [
    // At the stop when it was read, withdrawn, of another line.
    { minutes: -0.4, line: '84', service: 'gone', departing: true },
    { minutes: 9, line: '84', service: 'withdrawn', canceled: true },
    { minutes: 9, line: '87', service: 'other line' },
    // The very minute the short board ends at.
    { minutes: end, line: '84', service: 'edge' },
  ]);
  await read('11511@84', at(0));
  const calls = answers(3, []);
  const { departures } = await read('11511@84', at(3));
  assert.deepEqual(
    departures.filter(({ tripId }) => !tripId.includes('gone')).map((d) => [d.minutes, d.realtime]),
    [[Math.floor(end - 3), true]],
  );
  assert.equal(heavyReads(calls), 0);
});

test('the times the short boards listed are forgotten an hour after them', async () => {
  const answer = (now) =>
    stubFetch({ [board('11511')]: boardAnswer(now, [{ minutes: 5, service: String(now) }]) });
  answer(NOW);
  await read();
  const later = NOW + 66 * 60_000;
  answer(later);
  await read('11511', { now: later, mono: later - NOW });
  assert.equal(lastListed.get('11511').size, 1);
});

test('a canceled departure of the short board is settled, whatever the long one says', async () => {
  const short = busy(FILTERED_BOARD_LIMIT);
  short[9] = { minutes: 6, line: '84', service: '84', canceled: true };
  const late = { minutes: 80, delay: 74 * 60, line: '84', service: '84' };
  stubFetch({
    [whole('11511')]: boardAnswer(NOW, [late]),
    [board('11511')]: boardAnswer(NOW, short),
  });
  assert.deepEqual(minutes(await read('11511@84')), []);
});

test('a trip on demand is said to be one, and does not stand for a certain departure', async () => {
  const short = busy(FILTERED_BOARD_LIMIT);
  short[3] = { minutes: 2, line: '904', delay: null, onDemand: true };
  const later = { minutes: 70, line: '904', delay: null, service: 'later' };
  stubFetch({
    [whole('11511')]: boardAnswer(NOW, [later]),
    [board('11511')]: boardAnswer(NOW, short),
  });
  const cfg = normalizeConfig({ max_departures: 1 });
  const { departures } = await read('11511@904', { cfg });
  assert.deepEqual(
    departures.map((one) => [one.minutes, one.onDemand]),
    [
      [2, true],
      [70, false],
    ],
  );
  // The later ones unknown: an error, not "nothing but a trip to book".
  forgetAll();
  stubFetch({
    [whole('11511')]: { status: 503, body: '' },
    [board('11511')]: boardAnswer(NOW, short),
  });
  await assert.rejects(read('11511@904', { cfg }), ApiError);
});

test('the long board failing: what is known, or an error, never "no departure"', async () => {
  const short = busy(FILTERED_BOARD_LIMIT);
  stubFetch({
    [whole('11511')]: { status: 503, body: '' },
    [board('11511')]: boardAnswer(NOW, short),
  });
  await assert.rejects(read('11511@523'), ApiError);
  forgetAll();
  clearPauses();
  short[3] = { minutes: 2, line: '523' };
  stubFetch({
    [whole('11511')]: { status: 503, body: '' },
    [board('11511')]: boardAnswer(NOW, short),
  });
  assert.deepEqual(minutes(await read('11511@523')), [2]);
});

test('an empty board is "no departure" (22 hours), without another request', async () => {
  const calls = stubFetch({ [board('22511')]: boardAnswer(NOW, []) });
  assert.deepEqual(await read('22511'), { departures: [], message: '' });
  assert.equal(calls.length, 1);
});

test('a board is kept 10 s, as its Cache-Control says, and read once for two askers', async () => {
  const calls = stubFetch({ [board('11511')]: boardAnswer(NOW, [{}]) });
  await Promise.all([read(), read()]);
  await read('11511', { mono: BOARD_MAX_AGE_MS - 1 });
  assert.equal(calls.length, 1);
  await read('11511', { mono: BOARD_MAX_AGE_MS });
  assert.equal(calls.length, 2);
  // A monotonic clock before the read: never "fresh".
  await read('11511', { mono: 0 });
  assert.equal(calls.length, 3);
});

test('a board that is not dated of now is an error that says so', async () => {
  const dated = (seconds) => {
    forgetAll();
    stubFetch({ [board('11511')]: boardAnswer(NOW, [{}], { updated: NOW + seconds * 1000 }) });
    return read();
  };
  await dated(-DEAD_BOARD_SECONDS);
  await dated(FUTURE_BOARD_SECONDS);
  await assert.rejects(dated(-DEAD_BOARD_SECONDS - 1), (err) => {
    assert.match(err.userMessage.en, /not been updated for 10 min/);
    assert.match(err.userMessage.fr, /depuis 10 min/);
    return err instanceof ApiError;
  });
  await assert.rejects(dated(FUTURE_BOARD_SECONDS + 60), (err) => {
    assert.match(err.userMessage.en, /6 min in the future: check the clock/);
    return true;
  });
});

test('an answer that is not a board is unreadable, never "no departure"', async () => {
  const good = boardAnswer(NOW, [{}]).data;
  for (const body of [
    '<!DOCTYPE html><title>Przerwa techniczna</title>',
    '',
    '{}',
    '{"data":null}',
    'null',
    { data: [] },
    { data: { ...good, departures: undefined } },
    { data: { ...good, departures: {} } },
    { data: { ...good, updated_at: undefined } },
    { data: { ...good, updated_at: 'yesterday' } },
    { data: { ...good, departures: [null, 3, {}, { line: { number: '75' } }] } },
  ]) {
    forgetAll();
    stubFetch({ [board('11511')]: { status: 200, body } });
    await assert.rejects(
      read(),
      (err) => err instanceof ApiError && /unreadable/.test(err.userMessage?.en),
      JSON.stringify(body),
    );
  }
});

test('one malformed departure is skipped, the others are read', () => {
  const { data } = boardAnswer(NOW, [{ minutes: 2 }, { minutes: 4 }, { minutes: 6 }]);
  data.departures[0].line = null;
  data.departures[1].trip = null;
  const parsed = parseBoard(data, 0);
  assert.equal(parsed.departures.length, 2);
  // Without its trip: a line and a time, no direction.
  assert.equal(parsed.departures[0].headsign, '');
  // An estimate missing: the scheduled time.
  data.departures[2].departure_time.estimated = null;
  assert.equal(parseBoard(data, 0).departures[1].realtime, false);
});

test('the messages of the sign: one line of plain text, bounded', async () => {
  const messagesOf = async (messages) => {
    forgetAll();
    stubFetch({ [board('11511')]: boardAnswer(NOW, [{}], { messages }) });
    return (await read()).message;
  };
  assert.equal(
    await messagesOf(['Przystanek\n&#34;Plac Rodła&#34; <b>nieczynny</b>', '', 'Objazd.']),
    'Przystanek "Plac Rodła" nieczynny Objazd.',
  );
  assert.equal(await messagesOf([null, { a: 1 }, 'Objazd.']), 'Objazd.');
  assert.ok((await messagesOf(['słowo '.repeat(400)])).length <= 500);
  assert.equal(await messagesOf(null), '');
});

test('a stop that does not exist is named, and not asked again at each refresh', async () => {
  const calls = stubFetch({ [board('99999')]: UNKNOWN_STOP });
  await assert.rejects(read('99999'), (err) => {
    assert.match(err.userMessage.fr, /^L’arrêt 99999 n’existe pas/);
    return true;
  });
  await assert.rejects(read('99999'), (err) => {
    assert.match(err.userMessage.fr, /99999 n’existe pas.*Prochain essai dans 1 min/);
    return true;
  });
  assert.equal(calls.length, 1);
  // Not a number of a pole: nothing is sent.
  await assert.rejects(read('Plac Rodła'), (err) => /does not exist/.test(err.userMessage.en));
  await assert.rejects(read('1151'), ApiError);
  assert.equal(calls.length, 1);
});

test('the API gone is not a stop that does not exist', async () => {
  stubFetch({ [board('11511')]: { status: 404, body: '{"message":"Endpoint not found."}' } });
  await assert.rejects(read(), (err) => {
    assert.match(err.userMessage.en, /not published any more \(HTTP 404\)/);
    return true;
  });
});

test('a stop is described by its lines and directions, asked once a day', async () => {
  const calls = stubFetch({
    [board('11511')]: boardAnswer(NOW, [
      { line: '107', headsign: 'Police Rynek' },
      { line: '87', headsign: 'Podbórz' },
      { line: '107', headsign: 'Police Rynek' },
      { line: '107', headsign: 'Kołłątaja' },
    ]),
  });
  const description = await describeStop('11511', { mono: 0 });
  assert.equal(formatRoutes(description), '87 → Podbórz, 107 → Police Rynek/Kołłątaja');
  assert.equal(description.name, 'Plac Rodła');
  await describeStop('11511', { mono: 23 * 3600_000 });
  assert.equal(calls.length, 1);
  await describeStop('11511', { mono: 24 * 3600_000 });
  assert.equal(calls.length, 2);
  assert.equal(formatRoutes(null), '');
  forgetAll();
  stubFetch({ [board('11511')]: { status: 500, body: '' } });
  assert.equal(await describeStop('11511'), null);
});
