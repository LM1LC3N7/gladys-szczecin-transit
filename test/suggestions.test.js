// -----------------------------------------------------------------------------
// "Near my home": the stops suggested from the house location, and the
// connection status that tells the user what to do next.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { boardAnswer, forgetAll } from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { refreshSuggestions, suggestedStopLabel } from '../src/devices/suggestions.js';
import { buildDiscoveredDevices } from '../src/devices/index.js';
import { stopByCode, stopsNear } from '../src/api/stops.js';
import { recordReadSuccess } from '../src/devices/outage.js';
import { describeStatus, inventory } from '../src/status.js';

const BOARDS = '/api/v2/departure-boards/';
const HOME = stopByCode('11511');
const NEAR = stopsNear(HOME, 600).map((stop) => stop.code);
const served = () => boardAnswer(Date.now(), [{ line: '107', headsign: 'Police Rynek' }]);

/** A house at the stop 11511. */
function home() {
  const gladys = createFakeGladys();
  gladys.houses = [{ id: 'h', name: 'Home', latitude: HOME.lat, longitude: HOME.lon }];
  return gladys;
}

beforeEach(() => forgetAll());
afterEach(() => restoreFetch());

test('the closest stops are suggested, with the directions of their lines', async () => {
  const calls = stubFetch({ [BOARDS]: served() });
  const gladys = home();
  const config = normalizeConfig({ nearby_stops: 3, watch_lines: false });
  const found = await refreshSuggestions(gladys, config);
  assert.equal(found.status, 'ok');
  assert.deepEqual(
    found.stops.map((stop) => stop.id),
    NEAR.slice(0, 3),
  );
  assert.equal(calls.length, 3);
  // Without typing anything, the Discovery screen offers them.
  const names = buildDiscoveredDevices(gladys, config).map((device) => device.name);
  assert.match(names[0], /^Szczecin – Plac Rodła \(107 → Police Rynek\)/);
  assert.equal(new Set(names).size, 3, names.join());
});

test('a stop nothing leaves from is passed over, a few of them at most', async () => {
  const empty = NEAR.slice(0, 2);
  stubFetch({
    [BOARDS]: (url) =>
      empty.some((code) => url.includes(`/${code}?`)) ? boardAnswer(Date.now(), []) : served(),
  });
  const found = await refreshSuggestions(home(), normalizeConfig({ nearby_stops: 2 }));
  assert.deepEqual(
    found.stops.map((stop) => stop.id),
    NEAR.slice(2, 4),
  );
  forgetAll();
  const calls = stubFetch({ [BOARDS]: () => boardAnswer(Date.now(), []) });
  const none = await refreshSuggestions(home(), normalizeConfig({ nearby_stops: 1 }));
  assert.equal(none.status, 'none');
  assert.equal(calls.length, 5);
});

test('a server that does not answer is asked once, the stops are still suggested', async () => {
  const calls = stubFetch({ [BOARDS]: { status: 503, body: '' } });
  const found = await refreshSuggestions(home(), normalizeConfig({ nearby_stops: 3 }));
  assert.equal(found.stops.length, 3);
  assert.equal(calls.length, 1);
  assert.match(found.stops[0].label, /^Plac Rodła/);
});

test('each reason for having nothing to suggest has its own status', async () => {
  stubFetch({ [BOARDS]: served() });
  const gladys = createFakeGladys();
  const config = normalizeConfig({ watch_lines: false });
  const reason = async (cfg = config) => {
    const { status } = await refreshSuggestions(gladys, cfg);
    const shown = describeStatus(gladys, cfg);
    assert.equal(shown.connected, false);
    return [status, shown.message.fr];
  };
  gladys.houses = [{ id: 'h', name: 'Home', latitude: null, longitude: null }];
  let [status, message] = await reason();
  assert.equal(status, 'no_location');
  assert.match(message, /Paramètres → Maisons/);
  gladys.houses = new Error('HTTP 403');
  [status, message] = await reason();
  assert.equal(status, 'no_house');
  assert.match(message, /n’a pas partagé/);
  // A house far from Szczecin.
  gladys.houses = [{ id: 'h', name: 'Cottage', latitude: 51.18, longitude: 15.57 }];
  [status, message] = await reason();
  assert.equal(status, 'none');
  assert.match(message, /à moins de 600 m/);
  [status, message] = await reason(normalizeConfig({ nearby_stops: 0, watch_lines: false }));
  assert.equal(status, 'disabled');
  assert.match(message, /Rien à surveiller/);
});

test('the network alone does not hide why no stop was found', async () => {
  const gladys = createFakeGladys();
  gladys.houses = [];
  const config = normalizeConfig({});
  await refreshSuggestions(gladys, config);
  const status = describeStatus(gladys, config);
  assert.equal(status.connected, true);
  assert.match(status.message.fr, /^Prêt : l’état du réseau à ajouter.*Paramètres → Maisons/);
});

test('a name the user typed is never prefixed', async () => {
  const gladys = createFakeGladys();
  const config = normalizeConfig({
    stops: '11511:My bus, 20111@8',
    nearby_stops: 0,
    watch_lines: false,
  });
  await refreshSuggestions(gladys, config);
  assert.deepEqual(
    buildDiscoveredDevices(gladys, config).map((device) => device.name),
    ['My bus', 'Szczecin – Gumieńce 20111 (8)'],
  );
});

test('a suggested label: the name, then the first routes and their direction', () => {
  assert.equal(suggestedStopLabel({ code: '1', name: 'Main St' }, null), 'Main St');
  assert.equal(suggestedStopLabel({ code: '1', name: '' }, null), '1');
  const busy = {
    name: 'Hub',
    routes: Array.from({ length: 12 }, (_, index) => ({
      route: String(index + 1),
      headsigns: ['Somewhere far away'],
    })),
  };
  assert.match(
    suggestedStopLabel({ code: '1', name: 'Hub' }, busy),
    /^Hub \(1 → Somewhere far away, 2 → Somewhere far away, …\)$/,
  );
});

test('status: devices to add, then what is watched and the source', async () => {
  stubFetch({ [BOARDS]: served() });
  const gladys = home();
  const config = normalizeConfig({ nearby_stops: 2 });
  await refreshSuggestions(gladys, config);
  const waiting = describeStatus(gladys, config);
  assert.equal(waiting.connected, true);
  assert.equal(
    waiting.message.fr,
    'Prêt : 2 arrêts et l’état du réseau à ajouter. Ouvrez l’onglet « Découverte » de cette ' +
      'intégration et cliquez sur « Ajouter ». Source : ZDiTM Szczecin (CC0 1.0).',
  );
  gladys.devices = buildDiscoveredDevices(gladys, config);
  recordReadSuccess('transit-lines:network');
  const status = describeStatus(gladys, config);
  assert.equal(
    status.message.en,
    'Connected. Watching 2 stops and the network status. Source: ZDiTM Szczecin (CC0 1.0).',
  );
  assert.equal(
    status.message.fr,
    'Connecté. Surveille 2 arrêts et l’état du réseau. Source : ZDiTM Szczecin (CC0 1.0).',
  );
});

test('inventory', () => {
  const stop = { type: 'transit-stop' };
  assert.deepEqual(inventory([stop]), { en: '1 stop', fr: '1 arrêt' });
  assert.deepEqual(inventory([{ type: 'transit-lines' }]), {
    en: 'the network status',
    fr: 'l’état du réseau',
  });
});
