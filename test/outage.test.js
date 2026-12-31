// -----------------------------------------------------------------------------
// What the devices show when the feeds go wrong: an alerts feed that cannot be
// told from "no alert" (empty, no header, stale) is never "Normal", and a
// source that keeps failing leaves "Unknown" / 999 on screen, not the last
// values.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import {
  ALERTS,
  alertsFeed,
  board,
  boardAnswer,
  forgetAll,
  lineAlert,
  whole,
} from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { PublishError } from '../src/devices/publish.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import {
  LONG_FAILURE_MS,
  OUTAGE_AFTER_MS,
  outageOf,
  recordReadFailure,
  recordReadSuccess,
  setOutageListener,
} from '../src/devices/outage.js';
import { NO_DATA_SUMMARY, NO_DEPARTURE_MINUTES } from '../src/devices/stop.js';
import { clearBoards } from '../src/api/board.js';
import { clearPauses } from '../src/api/http.js';
import { describeStatus } from '../src/status.js';
import { NETWORK } from '../src/network.js';

const BOARD = board('11511');
const LINES_ID = 'transit-lines:network';
const STOP_ID = 'transit-stop:11511';

const config = normalizeConfig({ stops: '11511', language: 'fr', max_departures: 2 });
const alertsRoutes = (alerts, timestamp) => ({ [ALERTS]: alertsFeed(alerts, timestamp) });

function createdGladys() {
  const gladys = createFakeGladys();
  gladys.devices = [
    { external_id: LINES_ID, name: 'Szczecin – Network', params: [] },
    {
      external_id: STOP_ID,
      name: 'Bus stop',
      params: [
        { name: 'stop_code', value: '11511' },
        { name: 'routes', value: '' },
      ],
    },
  ];
  return gladys;
}

const lastText = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1)?.text;
const lastState = (gladys, feature) =>
  gladys.published.filter((entry) => entry.featureExternalId === feature).at(-1)?.state;

const lineEventsOf = (gladys) => gladys.sceneEvents.map(({ data }) => `${data.line} ${data.event}`);

const MINUTE = 60_000;
/** The failures, a minute apart, that make an outage: the last one is 3 minutes after the first. */
const OUTAGE_POLLS = 4;
/** The monotonic clock, which moves by a minute at each poll. */
let polls = 0;
const realNow = performance.now.bind(performance);

/** Poll a device a minute later, its interval elapsed. */
async function poll(gladys, externalId) {
  polls += 1;
  clearPollSchedule();
  return pollDevice(gladys, { external_id: externalId }, config).then(
    () => 'ok',
    (err) => err,
  );
}

beforeEach(() => {
  forgetAll();
  mock.method(performance, 'now', () => realNow() + polls * MINUTE);
});
afterEach(() => {
  mock.restoreAll();
  restoreFetch();
  setOutageListener(null);
});

// --- An alerts feed that says nothing is not "Normal" -------------------------

test('a stale alerts header: "Inconnu" with its cause, then the outage in the status line', async () => {
  const gladys = createdGladys();
  stubFetch(alertsRoutes([lineAlert('tram')], Math.floor(Date.now() / 1000) - 3600));
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  assert.equal(lastText(gladys, `${LINES_ID}:line_tram_status`), 'Inconnu');
  assert.match(lastText(gladys, `${LINES_ID}:line_tram_message`), /depuis 60 min/);
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  // From the third read in a row, the read fails: after 3 minutes, the
  // outage, and the status line says why.
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    assert.ok((await poll(gladys, LINES_ID)) instanceof Error);
  }
  // Without the minutes, which would stand still for hours.
  assert.match(describeStatus(gladys, config).message.fr, /alertes de Szczecin ne sont plus mises/);
  assert.doesNotMatch(describeStatus(gladys, config).message.fr, /\d+ min/);
  // The cause stays on every line, not only in the status line.
  for (const line of ['tram', 'bus']) {
    assert.equal(lastText(gladys, `${LINES_ID}:line_${line}_status`), 'Inconnu');
    assert.equal(
      lastText(gladys, `${LINES_ID}:line_${line}_message`),
      'Les alertes de Szczecin ne sont plus mises à jour : état du réseau inconnu.',
    );
  }
});

test('disrupted, then an empty body: no "Normal" published, no "restored" scene', async () => {
  const gladys = createdGladys();
  const blue = `${LINES_ID}:line_tram_status`;
  stubFetch(alertsRoutes([lineAlert('tram')]));
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  assert.equal(lastText(gladys, blue), 'Perturbé');

  restoreFetch();
  stubFetch({ [ALERTS]: new Uint8Array(0) });
  assert.ok((await poll(gladys, LINES_ID)) instanceof Error);
  assert.equal(lastText(gladys, blue), 'Perturbé');
  assert.deepEqual(gladys.sceneEvents, []);
});

test('disrupted, then a stale feed: "Inconnu" published, "restored" once at the next good read', async () => {
  const gladys = createdGladys();
  const blue = `${LINES_ID}:line_tram_status`;
  stubFetch(alertsRoutes([lineAlert('tram')]));
  await poll(gladys, LINES_ID);

  const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 86_400;
  restoreFetch();
  stubFetch(alertsRoutes([], twoDaysAgo));
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  assert.equal(lastText(gladys, blue), 'Inconnu');

  // Back to a fresh feed without the alert: the line did come back meanwhile.
  restoreFetch();
  stubFetch(alertsRoutes([]));
  assert.deepEqual(gladys.sceneEvents, []);
  for (let i = 0; i < 3; i += 1) await poll(gladys, LINES_ID);
  assert.equal(lastText(gladys, blue), 'Normal');
  assert.deepEqual(lineEventsOf(gladys), ['tram restored']);
});

// --- a source that keeps failing -------------------------------------------

test('an outage takes three failures in a row, and three minutes since the first', () => {
  const failure = (key, now) => {
    const { entered, inOutage, long } = recordReadFailure(key, null, now);
    return { entered, inOutage, long };
  };
  const no = { entered: false, inOutage: false, long: false };
  // Every 30 seconds: a hole of a minute and a half, or of three, is not one.
  for (let now = 0; now < 180_000; now += 30_000) assert.deepEqual(failure('a', now), no);
  assert.deepEqual(failure('a', 180_000), { entered: true, inOutage: true, long: false });
  const later = { entered: false, inOutage: true };
  assert.deepEqual(failure('a', LONG_FAILURE_MS - 1), { ...later, long: false });
  assert.deepEqual(failure('a', LONG_FAILURE_MS), { ...later, long: true });

  // Two failures are not one, however far apart: the third is.
  failure('b', 0);
  assert.deepEqual(failure('b', LONG_FAILURE_MS), no);
  assert.equal(failure('b', LONG_FAILURE_MS + 1).entered, true);

  // A tick may be a little early, and a good read starts the count again.
  for (const now of [0, 1]) failure('c', now);
  assert.equal(failure('c', OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(recordReadSuccess('c'), false);
  for (const now of [0, 1]) failure('c', OUTAGE_AFTER_MS + now);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS - 1).inOutage, false);
  assert.equal(failure('c', 2 * OUTAGE_AFTER_MS).entered, true);
  assert.equal(recordReadSuccess('c'), true);
});

test('a stop whose feed keeps failing shows 999, no route and "no data", then recovers', async () => {
  const gladys = createdGladys();
  let reports = 0;
  setOutageListener(() => {
    reports += 1;
  });
  const answer = () => boardAnswer(Date.now(), [{ minutes: 2.1 }], { messages: ['Objazd.'] });
  stubFetch({ [BOARD]: answer() });
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '75');

  restoreFetch();
  const calls = stubFetch({ [BOARD]: { status: 503, body: 'down' } });
  clearBoards();
  // Two minutes: the last values stand (one timeout must not blank a board).
  for (let i = 1; i < OUTAGE_POLLS; i += 1) await poll(gladys, STOP_ID);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  // Told of the first good read, not of these.
  assert.equal(reports, 1);
  // Three: unknown everywhere, and the status line told.
  const err = await poll(gladys, STOP_ID);
  assert.ok(err instanceof Error);
  assert.equal(calls.length, 3, 'the paused source is not asked each time');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), NO_DEPARTURE_MINUTES);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_2`), NO_DEPARTURE_MINUTES);
  assert.equal(lastText(gladys, `${STOP_ID}:departure_1_route`), '');
  assert.equal(lastText(gladys, `${STOP_ID}:departures`), NO_DATA_SUMMARY.fr);
  assert.equal(lastText(gladys, `${STOP_ID}:message`), '');
  assert.equal(reports, 2);
  const published = gladys.published.length;
  await poll(gladys, STOP_ID);
  assert.equal(gladys.published.length, published, 'the unknown states are published once');

  // The status line names it; every created device down is not "connected".
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true, 'the lines device still reads');
  // Sent once, on screen for hours: no delay to the next try, it grows.
  assert.match(status.message.fr, /ont mal répondu.*réessaie toute seule/);
  assert.doesNotMatch(status.message.fr, /Prochain essai|\d+ min/);
  assert.match(status.message.fr, /1 appareil/);

  // Back: real values again, and the status line told.
  restoreFetch();
  stubFetch({ [BOARD]: answer() });
  clearPauses();
  assert.equal(await poll(gladys, STOP_ID), 'ok');
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 2);
  assert.equal(reports, 3);
  assert.doesNotMatch(describeStatus(gladys, config).message.fr, /mal répondu/);
});

test('another cause during an outage is told, the same one is not told again', () => {
  let reports = 0;
  setOutageListener(() => {
    reports += 1;
  });
  const down = { lastingMessage: { en: 'down', fr: 'en panne' } };
  for (let i = 0; i < 6; i += 1) recordReadFailure('a', down, i * MINUTE);
  assert.equal(reports, 1);
  // A failure without an explanation keeps the last one.
  recordReadFailure('a', new Error('timeout'), 7 * MINUTE);
  assert.equal(reports, 1);
  recordReadFailure('a', { lastingMessage: { en: 'gone', fr: 'parti' } }, 8 * MINUTE);
  assert.equal(reports, 2);
  assert.equal(outageOf(['a']).userMessage.en, 'gone');
});

test('nothing read yet is not "connected"', async () => {
  const gladys = createdGladys();
  const status = () => describeStatus(gladys, config);
  const statuses = [];
  setOutageListener(() => statuses.push(status()));
  assert.equal(status().connected, false);
  assert.match(status().message.en, /^First reading of the Szczecin open data under way/);
  assert.match(status().message.fr, /^Première lecture .* en cours/);
  // The server down at the start: still not, before the outage is declared.
  stubFetch({ [BOARD]: { status: 503, body: '' } });
  await poll(gladys, STOP_ID);
  assert.equal(status().connected, false);
  // The first good read tells the status line, the next one does not.
  stubFetch({ [BOARD]: boardAnswer(Date.now(), [{ minutes: 2.1 }]) });
  await poll(gladys, STOP_ID);
  await poll(gladys, STOP_ID);
  // Nor does the first one of another device: the line says the same.
  stubFetch(alertsRoutes([]));
  await poll(gladys, LINES_ID);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].connected, true);
  assert.match(statuses[0].message.fr, /^Connecté\./);
});

test('the board of 22 hours down: the short one read each minute, the heavy one ever later', async (t) => {
  let ms = 0;
  const wall = Date.UTC(2026, 11, 30, 12);
  t.mock.method(Date, 'now', () => wall + ms);
  t.mock.method(performance, 'now', () => 1_000_000 + ms);
  const gladys = createdGladys();
  const id = 'transit-stop:11511@84';
  gladys.devices = [
    {
      external_id: id,
      name: 'The 84',
      params: [
        { name: 'stop_code', value: '11511' },
        { name: 'routes', value: '84' },
      ],
    },
  ];
  const minute = () => ms / 60_000;
  const asked = { short: [], heavy: [] };
  stubFetch({
    [whole('11511')]: () => {
      asked.heavy.push(minute());
      return { status: 500, body: '' };
    },
    [BOARD]: () => {
      asked.short.push(minute());
      const others = Array.from({ length: 49 }, (_, index) => ({ minutes: 1 + index }));
      return boardAnswer(wall + ms, [{ minutes: 40.5 - minute(), line: '84' }, ...others]);
    },
  });
  const results = [];
  for (; minute() < 32; ms += 60_000) {
    results.push(await pollDevice(gladys, { external_id: id }, config).catch((err) => err));
    assert.equal(lastState(gladys, `${id}:departure_1`), 40 - minute());
  }
  assert.ok(results.every((one) => one === undefined));
  assert.equal(asked.short.length, 32);
  assert.deepEqual(asked.heavy, [0, 1, 3, 7, 15, 31]);
});

test('every created device in outage: the integration is not "connected"', async () => {
  const gladys = createdGladys();
  stubFetch({ [BOARD]: { status: 503, body: 'down' }, [ALERTS]: { status: 503, body: 'down' } });
  for (let i = 0; i < OUTAGE_POLLS; i += 1) await poll(gladys, STOP_ID);
  for (let i = 0; i < OUTAGE_POLLS; i += 1) await poll(gladys, LINES_ID);
  assert.equal(lastText(gladys, `${LINES_ID}:line_tram_status`), 'Inconnu');
  assert.match(lastText(gladys, `${LINES_ID}:line_tram_message`), /ont mal répondu.*toute seule/);
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, false);
  assert.match(status.message.en, /Every device shows/);
});

test('one device in outage, another still publishing: the attribution stays', async () => {
  const gladys = createdGladys();
  stubFetch({ [BOARD]: { status: 503, body: 'down' }, ...alertsRoutes([]) });
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    clearPauses();
    await poll(gladys, STOP_ID);
    await poll(gladys, LINES_ID);
  }
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true);
  assert.match(status.message.en, /1 device\(s\) show/);
  assert.ok(status.message.en.endsWith(NETWORK.attribution.en), status.message.en);
  assert.ok(status.message.fr.endsWith(NETWORK.attribution.fr), status.message.fr);
});

test('a line that changes during an outage is announced once, at the first good read', async () => {
  const disrupted = alertsRoutes([lineAlert('tram')]);
  const normal = alertsRoutes([]);
  for (const [before, after, expected] of [
    [normal, disrupted, ['tram disrupted']],
    [disrupted, normal, ['tram restored']],
    [disrupted, disrupted, []],
    [normal, normal, []],
  ]) {
    for (const failures of [OUTAGE_POLLS, 30]) {
      forgetAll();
      clearPauses();
      const gladys = createdGladys();
      stubFetch(before);
      await poll(gladys, LINES_ID);
      stubFetch({ [ALERTS]: { status: 503, body: 'down' } });
      for (let i = 0; i < failures; i += 1) await poll(gladys, LINES_ID);
      assert.equal(lastText(gladys, `${LINES_ID}:line_tram_status`), 'Inconnu');
      stubFetch(after);
      clearPauses();
      for (let i = 0; i < 3; i += 1) assert.equal(await poll(gladys, LINES_ID), 'ok');
      assert.deepEqual(lineEventsOf(gladys), expected);
    }
  }
});

test('a line unknown at the first read is not news once it is known', async () => {
  const gladys = createdGladys();
  stubFetch(alertsRoutes([], Math.floor(Date.now() / 1000) - 2 * 86_400));
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  assert.equal(lastText(gladys, `${LINES_ID}:line_tram_status`), 'Inconnu');
  stubFetch(alertsRoutes([lineAlert('tram')]));
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  assert.deepEqual(gladys.sceneEvents, []);
  stubFetch(alertsRoutes([]));
  assert.equal(await poll(gladys, LINES_ID), 'ok');
  assert.deepEqual(lineEventsOf(gladys), ['tram restored']);
});

test('a hole of 5 minutes loses no approach, a longer one announces none late', async () => {
  // A bus due in 12 minutes, then 4 after the hole: 10 and 5 are crossed in it.
  const start = Date.now();
  const at = (minutes) =>
    boardAnswer(start, [{ minutes: minutes + 0.5, delay: (minutes - 12) * 60 }]);
  for (const [failures, expected] of [
    [3, ['5', '10', '3']],
    [5, ['5', '10', '3']],
    [6, ['3']],
  ]) {
    forgetAll();
    const gladys = createdGladys();
    const read = (answer) => {
      clearBoards();
      clearPauses();
      stubFetch({ [BOARD]: answer });
      return poll(gladys, STOP_ID);
    };
    await read(at(12));
    for (let i = 0; i < failures; i += 1) await read({ status: 503, body: 'down' });
    await read(at(4));
    await read(at(3));
    const live = gladys.sceneEvents.filter(({ data }) => data.tracking === 'live');
    assert.deepEqual(
      live.map(({ data }) => data.threshold),
      expected,
    );
  }
});

test('a stop that cannot be read does not put the others in outage', async () => {
  const gladys = createdGladys();
  const other = 'transit-stop:11512';
  gladys.devices.push({
    external_id: other,
    name: 'Other stop',
    params: [
      { name: 'stop_code', value: '11512' },
      { name: 'routes', value: '' },
    ],
  });
  stubFetch({
    [BOARD]: boardAnswer(Date.now(), [{ minutes: 5.5 }]),
    [board('11512')]: { status: 500, body: 'down' },
  });
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    assert.equal(await poll(gladys, STOP_ID), 'ok');
    // The clock moves by a minute at each poll: two devices, two minutes a round.
    assert.ok((await poll(gladys, other)) instanceof Error);
  }
  assert.deepEqual(outageOf([STOP_ID, other]).keys, [other]);
  assert.equal(lastState(gladys, `${STOP_ID}:departure_1`), 5);
  assert.equal(lastState(gladys, `${other}:departure_1`), NO_DEPARTURE_MINUTES);
  assert.equal(describeStatus(gladys, config).connected, true);
});

test('Gladys refusing the states is no outage of the network', async () => {
  const gladys = createdGladys();
  const accept = gladys.publishStates;
  const refuse = async () => {
    throw new Error('Gladys is restarting');
  };
  const down = { [ALERTS]: { status: 503, body: 'down' } };
  const status = () => lastText(gladys, `${LINES_ID}:line_tram_status`);
  gladys.publishStates = refuse;
  stubFetch(alertsRoutes([]));
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    const err = await poll(gladys, LINES_ID);
    assert.ok(err instanceof PublishError);
    assert.equal(err.message, 'Gladys is restarting');
  }
  assert.deepEqual(outageOf([LINES_ID]).keys, []);

  // Gladys misses the unknown states: they are sent again at the next failed read.
  stubFetch(down);
  for (let i = 0; i < OUTAGE_POLLS; i += 1) {
    assert.ok(!((await poll(gladys, LINES_ID)) instanceof PublishError));
  }
  assert.deepEqual(outageOf([LINES_ID]).keys, [LINES_ID]);
  assert.equal(status(), undefined);
  gladys.publishStates = accept;
  await poll(gladys, LINES_ID);
  assert.equal(status(), 'Inconnu');

  // The network answers again: its outage is over, whatever Gladys does.
  gladys.publishStates = refuse;
  clearPauses();
  stubFetch(alertsRoutes([]));
  assert.ok((await poll(gladys, LINES_ID)) instanceof PublishError);
  assert.deepEqual(outageOf([LINES_ID]).keys, []);
});

test('the lines keep the cause their outage started with', async () => {
  const gladys = createdGladys();
  const messages = () =>
    gladys.published
      .filter(({ featureExternalId }) => featureExternalId === `${LINES_ID}:line_tram_message`)
      .map(({ text }) => text);
  stubFetch({ [ALERTS]: { status: 503, body: 'down' } });
  // Asked again after 1, 2, then 4 minutes, paused in between: not one message for each.
  for (let i = 0; i < 12; i += 1) await poll(gladys, LINES_ID);
  assert.equal(messages().length, 1);
});
