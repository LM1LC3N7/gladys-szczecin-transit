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
  FUTURE_BOARD_SECONDS,
  MAX_DELAY_SECONDS,
  MIN_DELAY_SECONDS,
  parseBoard,
  WHOLE_MAX_AGE_MS,
} from '../src/api/board.js';
import { ApiError } from '../src/api/client.js';
import { clearPauses } from '../src/api/http.js';
import { normalizeConfig, parseStopEntry } from '../src/config.js';
import { board, boardAnswer, forgetAll, UNKNOWN_STOP, whole } from './helpers/fixtures.js';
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
        at: 210,
      },
      {
        route: '101',
        headsign: 'Police Rynek',
        minutes: 11,
        delaySeconds: undefined,
        realtime: false,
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
    [whole('11511')]: boardAnswer(NOW, [
      ...busy(FILTERED_BOARD_LIMIT),
      // Within the span of the short board, which does not list it any more.
      { minutes: 10, line: '523', service: 'gone' },
      night,
    ]),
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
  assert.deepEqual(minutes(await read('11511@3')), [3, 50]);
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
