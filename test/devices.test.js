// -----------------------------------------------------------------------------
// Devices: discovery payloads, polling, publication, manifest actions.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { assertCoreDevice } from './helpers/coreFeature.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import {
  ALERTS,
  alertsFeed,
  board,
  boardAnswer,
  forgetAll,
  lineAlert,
} from './helpers/fixtures.js';
import { GLADYS_POLL_FREQUENCIES_MS, normalizeConfig } from '../src/config.js';
import {
  ACTIONS,
  buildBlueprints,
  buildDiscoveredDevices,
  DeviceSelectionError,
  findSelectedBlueprint,
  linesBlueprint,
  pollDevice,
  refreshDeviceNow,
} from '../src/devices/index.js';
import { clearBoards } from '../src/api/board.js';
import { formatSummary, NO_DEPARTURE_MINUTES, summaryRows } from '../src/devices/stop.js';

const STOP = 'transit-stop:11511';
const config = normalizeConfig({
  stops: '11511, 20111@8:Tram to work',
  max_departures: 2,
  language: 'fr',
});

function routes(extra = {}) {
  return {
    [board('11511')]: boardAnswer(Date.now(), [{ minutes: 3.1 }], { messages: ['Objazd.'] }),
    [board('20111')]: boardAnswer(Date.now(), [
      { minutes: 2.5, line: '10' },
      { minutes: 5.5, line: '8' },
    ]),
    [ALERTS]: alertsFeed([lineAlert('tram')]),
    ...extra,
  };
}
/** What each feature last received. */
const shown = (gladys) =>
  Object.fromEntries(
    gladys.published.map((entry) => [entry.featureExternalId, entry.state ?? entry.text]),
  );

beforeEach(() => forgetAll());
afterEach(() => restoreFetch());

test('one device per watched stop, and one for the network', () => {
  const devices = buildDiscoveredDevices(createFakeGladys(), config);
  assert.deepEqual(
    devices.map((device) => [device.external_id, device.name]),
    [
      ['transit-lines:network', 'Szczecin – Réseau'],
      [STOP, 'Szczecin – Plac Rodła 11511'],
      ['transit-stop:20111@8', 'Tram to work'],
    ],
  );
});

test('every device of every size is one the core accepts, in both languages', () => {
  const gladys = createFakeGladys();
  let features = 0;
  for (const language of ['en', 'fr']) {
    for (let max = 1; max <= 5; max += 1) {
      const cfg = normalizeConfig({ ...config, max_departures: max, language });
      for (const device of buildDiscoveredDevices(gladys, cfg)) {
        assert.ok(GLADYS_POLL_FREQUENCIES_MS.includes(device.poll_frequency), device.name);
        assert.equal(device.should_poll, true);
        assert.ok(device.features.every((feature) => feature.read_only === true));
        const ids = new Set(device.features.map((feature) => feature.external_id));
        assert.equal(ids.size, device.features.length);
        features += assertCoreDevice(device, `${device.name} ${max} ${language}`);
      }
    }
  }
  // Per language: two stops of 2 x max + 2 features, the network of 4.
  assert.equal(features, 2 * (2 * (4 + 6 + 8 + 10 + 12) + 5 * 4));
});

test('polling a stop publishes the board, its message, and 999 for what is missing', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: STOP }, config);
  assert.deepEqual(shown(gladys), {
    [`${STOP}:departure_1`]: 3,
    [`${STOP}:departure_1_route`]: '75',
    [`${STOP}:departure_2`]: NO_DEPARTURE_MINUTES,
    [`${STOP}:departure_2_route`]: '',
    [`${STOP}:departures`]: '75 3 min',
    [`${STOP}:message`]: 'Objazd.',
  });
});

test('polling the network publishes the status and the message of each kind', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: 'transit-lines:network' }, config);
  assert.deepEqual(shown(gladys), {
    'transit-lines:network:line_tram_status': 'Perturbé',
    'transit-lines:network:line_tram_message': '3: Tramwaje nie kursują.',
    'transit-lines:network:line_bus_status': 'Normal',
    'transit-lines:network:line_bus_message': '',
  });
});

test('the ticks inside the refresh interval do not read the board again', async () => {
  const calls = stubFetch(routes());
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: STOP }, config);
  clearBoards();
  await pollDevice(gladys, { external_id: STOP }, config);
  assert.equal(calls.length, 1);
  // A device just created is read right away, whole.
  const before = gladys.published.length;
  await refreshDeviceNow(gladys, { external_id: STOP }, config);
  assert.equal(calls.length, 2);
  assert.equal(gladys.published.length - before, 6);
});

test('a created device keeps refreshing once it is neither typed nor suggested', async () => {
  stubFetch(routes());
  const gladys = createFakeGladys();
  const empty = normalizeConfig({ watch_lines: false });
  const id = 'transit-stop:20111@8';
  gladys.devices = [
    {
      external_id: id,
      name: 'Tram to work',
      params: [
        { name: 'stop_code', value: '20111' },
        { name: 'routes', value: '8' },
      ],
    },
  ];
  assert.deepEqual(
    buildDiscoveredDevices(gladys, empty).map((device) => device.external_id),
    [id],
  );
  await pollDevice(gladys, { external_id: id }, empty);
  assert.equal(shown(gladys)[`${id}:departure_1`], 5);
});

test('many created stops share the limit of the API: a longer interval', () => {
  const gladys = createFakeGladys();
  const cfg = normalizeConfig({ stops: '11511', departures_poll_frequency: 30 });
  const interval = () => buildBlueprints(gladys, cfg).at(-1).pollIntervalMs(cfg);
  assert.equal(interval(), 30_000);
  gladys.devices = Array.from({ length: 40 }, (_, index) => ({
    external_id: `transit-stop:${20000 + index}`,
    params: [{ name: 'stop_code', value: String(20000 + index) }],
  }));
  assert.equal(interval(), 48_000);
});

test('a scene or a widget without a usable device says what to do', () => {
  const gladys = createFakeGladys();
  assert.throws(
    () => findSelectedBlueprint(gladys, undefined, config, 'transit-stop'),
    DeviceSelectionError,
  );
  assert.throws(
    () => findSelectedBlueprint(gladys, 'transit-lines:network', config, 'transit-stop'),
    DeviceSelectionError,
  );
  assert.throws(
    () => linesBlueprint(normalizeConfig({ watch_lines: false })),
    (err) => /not watched/.test(err.userMessage.en),
  );
});

test('the summary: "~" for a scheduled time', () => {
  const departures = [
    { route: '3', minutes: 0, realtime: true },
    { route: '75', minutes: 14, realtime: false },
  ];
  assert.match(formatSummary(departures, 'en'), /^3 0 min · 75 ~14 min$/);
});

test('a trip on demand is in the summary with its mention, never a counted departure', async () => {
  const onDemand = { line: '904', delay: null, onDemand: true };
  stubFetch(
    routes({
      [board('11511')]: boardAnswer(Date.now(), [
        { ...onDemand, minutes: 2.5 },
        { minutes: 8.5 },
        { ...onDemand, minutes: 62.5 },
      ]),
    }),
  );
  const gladys = createFakeGladys();
  await pollDevice(gladys, { external_id: STOP }, config);
  const states = shown(gladys);
  assert.equal(states[`${STOP}:departure_1`], 8);
  assert.equal(states[`${STOP}:departure_1_route`], '75');
  assert.equal(states[`${STOP}:departure_2`], NO_DEPARTURE_MINUTES);
  assert.equal(
    states[`${STOP}:departures`],
    '904 ~2 min (à la demande, à réserver) · 75 8 min · 904 ~62 min (à la demande, à réserver)',
  );
  assert.match(
    formatSummary([{ route: '904', minutes: 3, realtime: false, onDemand: true }], 'en'),
    /^904 ~3 min \(on demand, to book\)$/,
  );
});

test('the summary: trips on demand never take the place of the certain ones', () => {
  const row = (minutes, onDemand) => ({ minutes, onDemand });
  const rows = summaryRows(
    [row(1, true), row(2, true), row(3, true), row(4, false), row(5, false), row(6, false)],
    2,
  );
  assert.deepEqual(
    rows.map(({ minutes }) => minutes),
    [1, 2, 4, 5],
  );
});

test('search_stops lists the numbers with the directions of their lines', async () => {
  stubFetch({ '/departure-boards/': boardAnswer(Date.now(), [{}]) });
  const search = (query) => ACTIONS.search_stops(createFakeGladys(), { fields: { query }, config });
  const message = await search('plac rodla');
  assert.match(message.fr, /^Collez un numéro dans « Arrêts »/);
  assert.match(message.fr, /^11511 — Plac Rodła \(75 → Osiedle Zawadzkiego\)$/m);
  assert.match((await search('zzzz qqqq')).en, /No stop matches "zzzz qqqq"/);
  assert.match((await search('a')).en, /at least 2 characters/);
  // A server down is asked once, and the stops are still listed.
  forgetAll();
  const calls = stubFetch({ '/departure-boards/': { status: 503, body: '' } });
  assert.match((await search('plac rodla')).en, /^11511 — Plac Rodła$/m);
  assert.equal(calls.length, 1);
});
