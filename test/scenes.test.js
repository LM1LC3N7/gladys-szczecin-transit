// -----------------------------------------------------------------------------
// Scene triggers (computed between two polls) and scene actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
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
} from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { pollDevice } from '../src/devices/index.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { departureCrossings, lineEvents, SCENE_TRIGGERS } from '../src/scenes/triggers.js';
import { SCENE_ACTIONS } from '../src/scenes/actions.js';
import { clearBoards } from '../src/api/board.js';
import { LINE_STATUS } from '../src/api/lines.js';

const config = normalizeConfig({ stops: '11511', language: 'fr' });
const alertsRoutes = (alerts) => ({ [ALERTS]: alertsFeed(alerts) });

beforeEach(() => forgetAll());
afterEach(() => restoreFetch());

const bus = (tripId, minutes, route = '130') => ({ tripId, route, minutes });

test('a bus is followed by its trip: every threshold it crosses fires once', () => {
  assert.deepEqual(
    departureCrossings([bus('A', 11)], [bus('A', 4)]).map((crossing) => crossing.threshold),
    [5, 10],
  );
  // The next bus taking the place of the one that left is not a crossing.
  assert.deepEqual(departureCrossings([bus('A', 1)], [bus('B', 9)]), []);
  // A bus appearing on the board did not approach.
  assert.deepEqual(departureCrossings([], [bus('A', 2)]), []);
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

test('the departure trigger carries the stop device and the threshold as a string', async () => {
  const gladys = createFakeGladys();
  const now = Date.now();
  const poll = async (departures) => {
    stubFetch({ [board('11511')]: boardAnswer(now, departures) });
    clearPollSchedule();
    clearBoards();
    await pollDevice(gladys, { external_id: 'transit-stop:11511' }, config);
  };
  // Scheduled in 6 min; first 90 s late, then 90 s early, under another id.
  await poll([{ minutes: 7.5, delay: 90, gtfsId: 1 }]);
  await poll([{ minutes: 4.5, delay: -90, gtfsId: 2 }]);
  assert.deepEqual(gladys.sceneEvents, [
    {
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: {
        stop: 'transit-stop:11511',
        stop_name: 'Szczecin – Plac Rodła 11511',
        route: '75',
        threshold: '5',
        minutes: 4,
      },
    },
  ]);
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
    minutes: 6,
    following_minutes: null,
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
