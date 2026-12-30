// -----------------------------------------------------------------------------
// Scene triggers (computed between two polls) and scene actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GladysApiError } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import {
  ALERTS,
  alertsFeed,
  board,
  boardAnswer,
  forgetAll,
  lineAlert,
  liveBoards,
} from './helpers/fixtures.js';
import { normalizeConfig, parseStopEntry } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import {
  departureCrossings,
  FORGET_RUN_MS,
  forgetSceneReading,
  forgetSceneReadings,
  lineEvents,
  publishSceneEvents,
  SCENE_TRIGGERS,
  TRUSTED_DELAY_SECONDS,
} from '../src/scenes/triggers.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { clearBoards, fetchDepartures } from '../src/api/board.js';
import { LINE_STATUS } from '../src/api/lines.js';

const config = normalizeConfig({ stops: '11511', language: 'fr' });
const alertsRoutes = (alerts) => ({ [ALERTS]: alertsFeed(alerts) });

/**
 * The time of every board of one test: a run is known by its scheduled time, to
 * the second, which must not move when a second ends between two reads.
 */
let boardNow;
beforeEach(() => {
  forgetAll();
  boardNow = Date.now();
});
afterEach(() => restoreFetch());

const bus = (tripId, minutes, realtime = true, extra = {}) => ({
  tripId,
  route: '130',
  minutes,
  realtime,
  delaySeconds: realtime ? 0 : undefined,
  ...extra,
});

/** Follow the reads of a stop: the crossings of each, as "live:5". */
function follower() {
  const known = new Map();
  return (departures, now = 0) =>
    departureCrossings(known, departures, now).map(
      ({ tracking, threshold }) => `${tracking}:${threshold}`,
    );
}
const live = (crossings) => crossings.filter((crossing) => crossing.startsWith('live:'));

test('a bus is followed by its trip: every mark it crosses fires, once per scope', () => {
  const read = follower();
  assert.deepEqual(read([bus('A', 11)]), []);
  assert.deepEqual(read([bus('A', 4)]), ['live:5', 'all:5', 'live:10', 'all:10']);
  // The next bus taking the place of the one that left is not a crossing, nor
  // is one appearing on the board.
  assert.deepEqual(read([bus('B', 9), bus('C', 2)]), []);
});

test('an estimate that swings fires each mark once per run', () => {
  const read = follower();
  const fired = [6, 5, 6, 5, 6, 5, 4].flatMap((minutes) => live(read([bus('A', minutes)])));
  assert.deepEqual(fired, ['live:5']);
  // Still true after a gap on the board, not for another run.
  assert.deepEqual(read([bus('B', 6)]), []);
  assert.deepEqual(read([bus('A', 6), bus('B', 5)]), ['live:5', 'all:5']);
  assert.deepEqual(read([bus('A', 5), bus('B', 5)]), []);
});

test('a scheduled bus only starts the scenes that ask for it', () => {
  const read = follower();
  assert.deepEqual(read([bus('A', 6, false)]), []);
  assert.deepEqual(read([bus('A', 4, false)]), ['all:5']);
  // Tracked at last: the scenes that wait for a vehicle have their event, the
  // others already had theirs.
  assert.deepEqual(read([bus('A', 3)]), ['live:3', 'all:3', 'live:5']);
});

test('the tracking of a bus on time stops: its scheduled time starts the scenes that take it', () => {
  const read = follower();
  // As seen at 14322 on 2026-12-30: tracked until 9 minutes.
  assert.deepEqual(read([bus('A', 16)]), []);
  assert.deepEqual(read([bus('A', 9)]), ['live:10', 'all:10', 'live:15', 'all:15']);
  const fired = [8, 7, 6, 5, 4, 3, 2, 1, 0].map((minutes) => read([bus('A', minutes, false)]));
  assert.deepEqual(fired, [[], [], [], ['all:5'], [], ['all:3'], ['all:2'], ['all:1'], []]);
  // Tracked again: only the scenes that wait for a vehicle are still owed.
  assert.deepEqual(read([bus('A', 0)]), ['live:1', 'live:2', 'live:3', 'live:5']);
});

test('the tracking of a bus far from its schedule stops: nothing until it is tracked again', () => {
  const read = follower();
  read([bus('A', 75, true, { delaySeconds: 3600 })]);
  assert.deepEqual(read([bus('A', 14, false)]), []);
  assert.deepEqual(read([bus('A', 4, false)]), []);
  assert.deepEqual(live(read([bus('A', 14, true, { delaySeconds: 600 })])), ['live:15']);
});

test('the last tracked delay decides, late or early, to the second', () => {
  const limit = TRUSTED_DELAY_SECONDS;
  for (const [delays, expected] of [
    [[limit], ['all:5']],
    [[limit + 1], []],
    [[-limit], ['all:5']],
    [[-limit - 1], []],
    // On time, then an hour late, and the reverse.
    [[0, 3600], []],
    [[60, 3600], []],
    [[3600, 0], ['all:5']],
  ]) {
    const read = follower();
    for (const delaySeconds of delays) read([bus('A', 20, true, { delaySeconds })]);
    assert.deepEqual(read([bus('A', 6, false)]).includes('all:5'), false);
    const events = read([bus('A', 5, false)]);
    assert.deepEqual(events, expected, delays.join());
  }
});

test('a trip on demand fires nothing, tracked or not', () => {
  const read = follower();
  for (const realtime of [false, true]) {
    for (const minutes of [16, 9, 1]) {
      assert.deepEqual(read([bus('A', minutes, realtime, { onDemand: true })]), []);
    }
  }
});

test('a run not listed for three hours is forgotten', () => {
  const known = new Map();
  departureCrossings(known, [bus('A', 16)], 0);
  departureCrossings(known, [bus('B', 16)], FORGET_RUN_MS);
  assert.deepEqual([...known.keys()], ['A', 'B']);
  departureCrossings(known, [], FORGET_RUN_MS + 1);
  assert.deepEqual([...known.keys()], ['B']);
});

test('line events: one per line whose status changed, unknown is a hole', () => {
  const lines = (statuses) =>
    Object.entries(statuses).map(([id, status]) => ({
      id,
      status,
      message: '',
      name: { en: id, fr: id },
    }));
  const { NORMAL, DISRUPTED, NOTICE, UNKNOWN } = LINE_STATUS;
  assert.deepEqual(
    lineEvents(
      { lines: lines({ 1: NORMAL, 2: DISRUPTED, 4: NORMAL, 5: DISRUPTED }) },
      { lines: lines({ 1: DISRUPTED, 2: NORMAL, 4: NOTICE, 5: UNKNOWN }) },
    ).map(({ line, event }) => [line.id, event]),
    [
      ['1', 'disrupted'],
      ['2', 'restored'],
      ['4', 'notice'],
    ],
  );
});

/** Poll the stop on a board written at the start of the test. */
async function poll(gladys, departures) {
  stubFetch({ [board('11511')]: boardAnswer(boardNow, departures) });
  clearPollSchedule();
  clearBoards();
  await pollDevice(gladys, { external_id: 'transit-stop:11511' }, config);
}
/** One run scheduled at a fixed time, `minutes` from now with its delay. */
const run = (minutes, delay = 0) => ({ minutes, delay });
const sent = (gladys) => gladys.sceneEvents.map(({ data }) => `${data.tracking}:${data.threshold}`);

test('the departure trigger carries the stop, the threshold and how the time is known', async () => {
  const gladys = createFakeGladys();
  // Scheduled in 6 min; first 90 s late, then 90 s early, under another id.
  await poll(gladys, [{ minutes: 7.5, delay: 90, gtfsId: 1 }]);
  await poll(gladys, [{ minutes: 4.5, delay: -90, gtfsId: 2 }]);
  const data = {
    stop: 'transit-stop:11511',
    stop_name: 'Szczecin – Plac Rodła 11511',
    route: '75',
    direction: 'Osiedle Zawadzkiego',
    threshold: '5',
    minutes: 4,
    realtime: true,
    timing: 'suivi en direct',
  };
  assert.deepEqual(
    gladys.sceneEvents,
    ['live', 'all'].map((tracking) => ({
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: { ...data, tracking },
    })),
  );
});

test('a scheduled departure says so to the scenes that take it', async () => {
  const gladys = createFakeGladys();
  // The scheduled time is dated to the second: the same run on both reads.
  const at = Math.floor(Date.now() / 1000) * 1000 + 5.5 * 60_000;
  const answer = (now) => boardAnswer(now, [{ minutes: (at - now) / 60_000, delay: null }]);
  for (const ahead of [60_000, 0]) {
    // First the board of a minute ago, as its countdown was then.
    stubFetch({ [board('11511')]: answer(Date.now()) });
    clearPollSchedule();
    clearBoards();
    const clock = Date.now() - ahead;
    const { now } = Date;
    Date.now = () => clock;
    try {
      await pollDevice(gladys, { external_id: 'transit-stop:11511' }, config);
    } finally {
      Date.now = now;
    }
  }
  assert.deepEqual(sent(gladys), ['all:5']);
  assert.equal(gladys.sceneEvents[0].data.realtime, false);
  assert.equal(gladys.sceneEvents[0].data.timing, 'prévu, non suivi');
});

test('from the board to the scene: the tracking of two buses stops on their approach', async () => {
  const start = Date.UTC(2026, 11, 30, 12);
  const clock = { now: start };
  const minute = 60_000;
  // Both scheduled in 12 min 30; one is on time, the other 40 min late.
  const scheduled = start + 12.5 * minute;
  const tracked = () => clock.now < start + 4 * minute;
  stubFetch({
    [board('11511')]: liveBoards(clock, () => [
      { at: scheduled, delay: tracked() ? 0 : null, line: '57', service: 'a' },
      {
        at: scheduled + (tracked() ? 40 * minute : 0),
        delay: tracked() ? 2400 : null,
        line: '66',
        service: 'b',
      },
    ]),
  });
  const gladys = createFakeGladys();
  const blueprint = {
    type: 'transit-stop',
    key: 'transit-stop:11511',
    deviceExternalId: () => 'transit-stop:11511',
  };
  for (; clock.now < scheduled; clock.now += minute) {
    const at = { now: clock.now, mono: clock.now - start };
    const reading = await fetchDepartures(config, parseStopEntry('11511'), at);
    await publishSceneEvents(gladys, blueprint, 'Plac Rodła', reading);
  }
  assert.deepEqual(
    gladys.sceneEvents.map(({ data }) => `${data.route} ${data.tracking}:${data.threshold}`),
    ['57 live:10', '57 all:10', '57 all:5', '57 all:3', '57 all:2', '57 all:1'],
  );
});

test('one bus, one event: after an outage, a new configuration, a refused event', async () => {
  const gladys = createFakeGladys();
  const live5 = () => sent(gladys).filter((one) => one === 'live:5').length;
  // The scheduled time stays: the delay follows the minutes.
  const at = (minutes) => run(minutes, (minutes - 5.5) * 60);
  const refused = gladys.publishSceneEvent;
  await poll(gladys, [at(6.5)]);
  gladys.publishSceneEvent = async () => {
    throw new GladysApiError(429, 'TOO_MANY_REQUESTS', 'Too many events');
  };
  await poll(gladys, [at(5.5)]);
  assert.equal(live5(), 0);
  // Not accepted by Gladys: sent by the next read, then never again.
  gladys.publishSceneEvent = refused;
  await poll(gladys, [at(5.4)]);
  assert.equal(live5(), 1);
  for (const forget of [() => forgetSceneReading('transit-stop:11511'), forgetSceneReadings]) {
    forget();
    // Where the bus stood is forgotten: nothing fires on the first read.
    await poll(gladys, [at(3.5)]);
    await poll(gladys, [at(6.5)]);
    await poll(gladys, [at(5.5)]);
    assert.equal(live5(), 1);
    assert.ok(!sent(gladys).includes('live:3'), sent(gladys).join());
  }
});

test('scene action get_next_departures reads now and filters by route', async () => {
  const next = (route, cfg = config, stop = 'transit-stop:11511') =>
    SCENE_ACTIONS.get_next_departures(createFakeGladys(), { fields: { stop, route }, config: cfg });
  const calls = stubFetch({
    [board('11511')]: boardAnswer(Date.now(), [
      { minutes: 1.5, line: '101' },
      { minutes: 6.6, line: '75' },
    ]),
  });
  // "075" reads as the 75.
  assert.deepEqual(await next('075'), {
    route: '75',
    direction: 'Osiedle Zawadzkiego',
    minutes: 6,
    realtime: true,
    timing: 'suivi en direct',
    following_minutes: null,
    following_realtime: null,
    summary: '75 6 min',
    count: 1,
  });
  // Asked for as a filtered board: a busy one may be full before the 75.
  assert.match(calls[0].url, /limit=50$/);
  assert.equal((await next('')).count, 2);
  assert.equal((await next('999')).count, 0);
  // A device of one line asked for another: nothing, and nothing read.
  const filtered = normalizeConfig({ stops: '11511@75' });
  const before = calls.length;
  assert.equal((await next('101', filtered, 'transit-stop:11511@75')).count, 0);
  assert.equal(calls.length, before);
});

test('scene action get_next_departures: a trip on demand is only told, not counted', async () => {
  const board82 = [
    { minutes: 3.5, line: '904', delay: null, onDemand: true },
    { minutes: 9.5, line: '75', delay: null },
    { minutes: 20.5, line: '75' },
  ];
  const ask = (route) =>
    SCENE_ACTIONS.get_next_departures(createFakeGladys(), {
      fields: { stop: 'transit-stop:11511', route },
      config,
    });
  stubFetch({ [board('11511')]: boardAnswer(Date.now(), board82) });
  const all = await ask('');
  assert.deepEqual(
    [all.route, all.minutes, all.realtime, all.timing, all.following_minutes, all.count],
    ['75', 9, false, 'prévu, non suivi', 20, 2],
  );
  assert.equal(all.following_realtime, true);
  assert.equal(all.summary, '904 ~3 min (à la demande, à réserver) · 75 ~9 min · 75 20 min');
  const only = await ask('904');
  assert.deepEqual(
    [only.route, only.direction, only.minutes, only.realtime, only.timing, only.count],
    ['', '', null, null, '', 0],
  );
  assert.equal(only.summary, '904 ~3 min (à la demande, à réserver)');
});

test('a failing action gives the scene log the explanation written for the user', async () => {
  stubFetch({ [board('11511')]: { status: 429, body: '' } });
  await assert.rejects(
    SCENE_ACTIONS.get_next_departures(createFakeGladys(), {
      fields: { stop: 'transit-stop:11511' },
      config,
    }),
    /limitent le nombre de requêtes/,
  );
});

test('the line trigger fires on the second poll, never on the first', async () => {
  const gladys = createFakeGladys();
  stubFetch(alertsRoutes([]));
  await pollDevice(gladys, { external_id: 'transit-lines:network' }, config);
  assert.deepEqual(gladys.sceneEvents, []);

  restoreFetch();
  stubFetch(alertsRoutes([lineAlert('bus', 'Linia 75 nie kursuje.')]));
  clearPollSchedule();
  await pollDevice(gladys, { external_id: 'transit-lines:network' }, config);
  assert.equal(gladys.sceneEvents.length, 1);
  assert.equal(gladys.sceneEvents[0].key, SCENE_TRIGGERS.LINE_STATUS_CHANGED);
  assert.deepEqual(gladys.sceneEvents[0].data, {
    line: 'bus',
    line_name: 'Bus',
    event: 'disrupted',
    message: 'Linia 75 nie kursuje.',
  });
});

test('scene action get_line_status', async () => {
  stubFetch(alertsRoutes([lineAlert('tram')]));
  const outputs = await SCENE_ACTIONS.get_line_status(createFakeGladys(), {
    fields: { line: 'tram' },
    config,
  });
  assert.equal(outputs.line_name, 'Tramways');
  assert.equal(outputs.status, 'disrupted');
  assert.equal(outputs.status_label, 'Perturbé');
  assert.equal(outputs.normal, false);

  await assert.rejects(
    SCENE_ACTIONS.get_line_status(createFakeGladys(), {
      fields: { line: 'tram' },
      config: normalizeConfig({ watch_lines: false }),
    }),
    /network is not watched/,
  );
});
