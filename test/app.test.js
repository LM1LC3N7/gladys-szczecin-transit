// -----------------------------------------------------------------------------
// src/app.js: the wiring of the SDK events, run against a fake Gladys
//: getConfig() failing in `connected` then the
// recovery, `disconnected` cancelling the pending try, the pauses read at
// start and saved at shutdown, no read before the configuration, and no read
// out of its interval for a configuration saved again unchanged or a device
// renamed.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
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
import { refreshCreatedDevices, stopRefreshLoop } from '../src/devices/refreshLoop.js';
import { normalizeConfig } from '../src/config.js';
import { fetchLineStatus, LINE_STATUS } from '../src/api/lines.js';
import { clearBoards } from '../src/api/board.js';
import { clearPollSchedule } from '../src/devices/pollSchedule.js';
import { setOutageListener } from '../src/devices/outage.js';

const BOARD = board('11511');
const STOP_ID = 'transit-stop:11511';
const RAW_CONFIG = { stops: '11511', nearby_stops: 0, language: 'fr' };
const silent = { info() {}, warn() {}, error() {}, debug() {} };

/** A fake Gladys that keeps the handlers the app registers. */
function wiredGladys({ getConfig } = {}) {
  const gladys = createFakeGladys();
  const handlers = { events: {}, actions: {}, sceneActions: {}, widgets: {} };
  Object.assign(gladys, {
    handlers,
    discovered: [],
    connects: 0,
    getConfigCalls: 0,
    onScanRequest: (fn) => (handlers.scan = fn),
    onPoll: (fn) => (handlers.poll = fn),
    onDeviceCreated: (fn) => (handlers.created = fn),
    onDeviceUpdated: (fn) => (handlers.updated = fn),
    onAction: (key, fn) => (handlers.actions[key] = fn),
    onSceneAction: (key, fn) => (handlers.sceneActions[key] = fn),
    onWidgetGet: (key, fn) => (handlers.widgets[key] = fn),
    onConfigUpdated: (fn) => (handlers.configUpdated = fn),
    on: (event, fn) => (handlers.events[event] = fn),
    handleShutdown: (fn) => (handlers.shutdown = fn),
    async connect() {
      gladys.connects += 1;
    },
    async getConfig() {
      gladys.getConfigCalls += 1;
      return getConfig ? getConfig(gladys.getConfigCalls) : RAW_CONFIG;
    },
    async publishDiscoveredDevices(devices) {
      gladys.discovered.push(devices);
    },
  });
  gladys.devices = [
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

/** Timers that only fire when told. */
function manualTimers() {
  const pending = new Map();
  let next = 1;
  return {
    pending,
    setTimeout(fn, ms) {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    async fireAll() {
      const due = [...pending.values()];
      pending.clear();
      for (const { fn } of due) await fn();
    },
  };
}

function feeds() {
  return stubFetch({
    [BOARD]: boardAnswer(Date.now(), [{ minutes: 5 }]),
    [ALERTS]: alertsFeed([]),
  });
}

/** Wait (bounded) for the background refresh the app starts. */
async function until(predicate, what) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const pauses = () => {
  const calls = { load: 0, stop: 0 };
  const stopped = Promise.resolve('saved');
  return {
    calls,
    stopped,
    load: async () => {
      calls.load += 1;
    },
    stop: () => {
      calls.stop += 1;
      return stopped;
    },
  };
};

beforeEach(() => forgetAll());
afterEach(() => {
  stopRefreshLoop();
  restoreFetch();
  setOutageListener(null);
});

test('start reads the pauses of the previous run, then connects', async () => {
  const gladys = wiredGladys();
  const store = pauses();
  createApp({
    gladys,
    logger: silent,
    pauses: store,
    timers: manualTimers(),
  }).start();
  assert.equal(store.calls.load, 1);
  assert.equal(gladys.connects, 1);
});

test('the shutdown handler hands back the save of the pauses', () => {
  const gladys = wiredGladys();
  const store = pauses();
  createApp({ gladys, logger: silent, pauses: store, timers: manualTimers() });
  assert.equal(gladys.handlers.shutdown('SIGTERM'), store.stopped);
  assert.equal(store.calls.stop, 1);
});

test('getConfig failing on `connected` is tried again, then the app starts', async () => {
  const gladys = wiredGladys({
    getConfig: (call) => {
      if (call === 1) throw new Error('busy');
      return RAW_CONFIG;
    },
  });
  const timers = manualTimers();
  const calls = feeds();
  createApp({
    gladys,
    logger: silent,
    pauses: pauses(),
    timers,
  });
  await gladys.handlers.events.connected();
  assert.equal(gladys.discovered.length, 0);
  assert.match(gladys.connectionStatuses.at(-1).message.en, /Waiting for the configuration/);
  assert.equal(gladys.connectionStatuses.at(-1).connected, false);
  assert.equal(timers.pending.size, 1);

  // Nothing read with the default configuration in the meantime.
  await gladys.handlers.poll({ external_id: STOP_ID });
  assert.equal(calls.length, 0);

  await timers.fireAll();
  assert.equal(gladys.getConfigCalls, 2);
  assert.equal(gladys.discovered.length, 1);
  await until(() => calls.some((call) => call.url.includes(BOARD)), 'the first read');
  // Not "connected" on the configuration alone: on the first good read.
  assert.equal(gladys.connectionStatuses[1].connected, false);
  assert.match(gladys.connectionStatuses[1].message.fr, /^Première lecture/);
  await until(() => gladys.connectionStatuses.at(-1).connected, 'the status after the first read');
  assert.match(gladys.connectionStatuses.at(-1).message.fr, /^Prêt/);
});

test('`disconnected` cancels the pending getConfig try', async () => {
  const gladys = wiredGladys({
    getConfig: () => {
      throw new Error('busy');
    },
  });
  const timers = manualTimers();
  createApp({
    gladys,
    logger: silent,
    pauses: pauses(),
    timers,
  });
  await gladys.handlers.events.connected();
  assert.equal(timers.pending.size, 1);
  gladys.handlers.events.disconnected();
  assert.equal(timers.pending.size, 0);
  assert.equal(gladys.getConfigCalls, 1);
});

test('the configuration saved again unchanged reads nothing out of its interval', async () => {
  const gladys = wiredGladys();
  const calls = feeds();
  createApp({
    gladys,
    logger: silent,
    pauses: pauses(),
    timers: manualTimers(),
  });
  await gladys.handlers.configUpdated(RAW_CONFIG);
  await until(() => gladys.published.length > 0, 'the first read published');
  const afterFirst = calls.length;
  assert.equal(afterFirst, 1);
  await gladys.handlers.configUpdated(RAW_CONFIG);
  await gladys.handlers.configUpdated({ ...RAW_CONFIG });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls.length, afterFirst);
  assert.equal(gladys.discovered.length, 3, 'still published, for the status line');

  // A real change reads again.
  await gladys.handlers.configUpdated({ ...RAW_CONFIG, max_departures: 2 });
  await until(() => calls.length > afterFirst, 'the read after a change');
});

test('a renamed device is not read out of its interval; a created one is', async () => {
  const gladys = wiredGladys();
  const calls = feeds();
  createApp({
    gladys,
    logger: silent,
    pauses: pauses(),
    timers: manualTimers(),
  });
  await gladys.handlers.events.connected();
  await until(() => gladys.published.length > 0, 'the first read published');
  const before = calls.length;
  // Without the board cache, only the interval can hold the read.
  clearBoards();
  await gladys.handlers.updated({ external_id: STOP_ID });
  assert.equal(calls.length, before);
  await gladys.handlers.created({ external_id: STOP_ID });
  assert.equal(calls.length, before + 1);
});

test('a refresh tick finding the previous one still running reads nothing', async () => {
  const gladys = wiredGladys();
  const realFetch = globalThis.fetch;
  let sent = 0;
  let answer;
  globalThis.fetch = () => {
    sent += 1;
    return new Promise((resolve) => {
      answer = resolve;
    });
  };
  try {
    const config = normalizeConfig(RAW_CONFIG);
    const first = refreshCreatedDevices(gladys, config);
    await until(() => sent === 1, 'the slow read');
    // The second tick, while the first read hangs (its interval forgotten:
    // only the overlap guard can hold it).
    clearPollSchedule();
    await refreshCreatedDevices(gladys, config);
    assert.equal(sent, 1);
    answer(Response.json(boardAnswer(Date.now(), [])));
    await first;
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a configuration change: no scene event from the readings before it', async () => {
  const gladys = wiredGladys();
  createApp({ gladys, logger: silent, pauses: pauses(), timers: manualTimers() });
  const start = Date.now();
  // One bus scheduled in 5 min 30, late or early.
  const wait = (minutes) =>
    stubFetch({
      [BOARD]: boardAnswer(start, [{ minutes, delay: (minutes - 5.5) * 60 }]),
      [ALERTS]: alertsFeed([]),
    });
  wait(6.5);
  await gladys.handlers.configUpdated(RAW_CONFIG);
  await until(() => gladys.published.length > 0, 'the first read published');
  const before = gladys.published.length;
  wait(4.5);
  await gladys.handlers.configUpdated({ ...RAW_CONFIG, max_departures: 2 });
  await until(() => gladys.published.length > before, 'the read after the change');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(gladys.sceneEvents, []);
});

test('a configuration change forgets the doubtful alerts headers counted', async () => {
  const gladys = wiredGladys();
  feeds();
  createApp({
    gladys,
    logger: silent,
    pauses: pauses(),
    timers: manualTimers(),
  });
  await gladys.handlers.events.connected();
  await until(() => gladys.published.length > 0, 'the first read published');
  restoreFetch();
  const nowMs = Date.now();
  const header = Math.floor(nowMs / 1000) - 3600;
  stubFetch({ [ALERTS]: alertsFeed([lineAlert('tram')], header) });
  const config = normalizeConfig(RAW_CONFIG);
  // Two doubtful reads in a row: one more would fail.
  await fetchLineStatus(config, { now: nowMs });
  await fetchLineStatus(config, { now: nowMs });
  await gladys.handlers.configUpdated({ ...RAW_CONFIG, max_departures: 2 });
  restoreFetch();
  stubFetch({ [ALERTS]: alertsFeed([lineAlert('tram')], header) });
  const status = await fetchLineStatus(config, { now: nowMs });
  assert.equal(status.lines[0].status, LINE_STATUS.UNKNOWN);
});
