// -----------------------------------------------------------------------------
// Real clock: the poll schedule lets a read through once per interval, never
// faster, whatever the number of ticks the core sends (measured on the real
// monotonic clock, intervals scaled down, wide margins); and the board itself
// is read at that period.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearPollSchedule, dueForRead, readFailed } from '../src/devices/pollSchedule.js';
import { changedStates, clearStateCache } from '../src/devices/stateCache.js';
import { clearBoards, fetchDepartures } from '../src/api/board.js';
import { normalizeConfig } from '../src/config.js';
import { board, boardAnswer } from './helpers/fixtures.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';

test('ticks every 10 ms, an interval of 200 ms: reads 200 ms apart, never closer', async (t) => {
  clearPollSchedule();
  t.after(() => clearPollSchedule());
  const reads = [];
  const deadline = performance.now() + 5_000;
  // Bounded: stops at 6 reads or 5 s, whichever comes first.
  while (reads.length < 6 && performance.now() < deadline) {
    if (dueForRead('stop:11511', 200)) reads.push(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(reads.length, 6, `only ${reads.length} reads in 5 s`);
  const gaps = reads.slice(1).map((at, i) => at - reads[i]);
  for (const gap of gaps) {
    // 0.9 of the interval is the tolerance of the schedule; late under load is
    // fine (a slow runner: 1 run in 40 passed 600 ms), early never.
    assert.ok(gap >= 180, `gap ${Math.round(gap)} ms`);
    assert.ok(gap <= 1_000, `gap ${Math.round(gap)} ms`);
  }
});

test('the board itself is read once per 30 s interval on a running clock, two triggers ticking', async (t) => {
  // The real monotonic clock, run 30 times faster: 30 s of the integration
  // last 1 s. The internal loop ticks every 15 s, the core every 15 s too,
  // 7.5 s later; every tick asks the poll schedule, then the board (its cache).
  const SCALE = 30;
  const config = normalizeConfig({ stops: '11511', departures_poll_frequency: 30 });
  const stop = config.watched.stops[0];
  const now = Date.now();
  const calls = stubFetch({ [board('11511')]: boardAnswer(now, [{ minutes: 5 }]) });
  const boardReads = () => calls.length;
  clearPollSchedule();
  clearBoards();
  t.after(() => {
    restoreFetch();
    clearPollSchedule();
    clearBoards();
  });
  const start = performance.now();
  const clock = () => (performance.now() - start) * SCALE + 1_000_000;
  const reads = [];
  const tick = async () => {
    const mono = clock();
    if (!dueForRead('stop:11511', 30_000, mono)) return;
    const before = boardReads();
    await fetchDepartures(config, stop, { now, mono });
    if (boardReads() > before) reads.push(mono);
  };
  const timers = [setInterval(tick, 15_000 / SCALE)];
  const core = setTimeout(() => timers.push(setInterval(tick, 15_000 / SCALE)), 7_500 / SCALE);
  t.after(() => {
    clearTimeout(core);
    timers.forEach(clearInterval);
  });
  await tick();
  // Bounded: 6 reads or 10 s of real time, whichever comes first.
  const deadline = performance.now() + 10_000;
  while (reads.length < 6 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  clearTimeout(core);
  timers.forEach(clearInterval);
  assert.equal(reads.length, 6, `only ${reads.length} reads`);
  const gaps = reads.slice(1).map((at, i) => at - reads[i]);
  for (const gap of gaps) {
    // Never read again under the floor of the schedule (27 s); a late tick
    // under load is fine, a skipped round (60 s) never.
    assert.ok(gap >= 27_000, `gap ${Math.round(gap)} ms`);
    assert.ok(gap < 59_000, `gap ${Math.round(gap)} ms`);
  }
});

test('a 5-minute source ticked every 30 s is read every 300 s, a failed one after a minute', () => {
  clearPollSchedule();
  const reads = [];
  for (let now = 0; now <= 900_000; now += 30_000) {
    if (dueForRead('lines', 300_000, now)) reads.push(now);
  }
  assert.deepEqual(reads, [0, 300_000, 600_000, 900_000]);
  readFailed('lines', 300_000, 900_000);
  assert.equal(dueForRead('lines', 300_000, 930_000), false);
  assert.equal(dueForRead('lines', 300_000, 960_000), true);
  clearPollSchedule();
});

test('an unchanged value is republished after 15 min of the monotonic clock, not the wall one', () => {
  clearStateCache();
  const state = [{ device_feature_external_id: 'x:feature', text: 'Normal' }];
  assert.equal(changedStates(state, performance.now()).length, 1);
  // The default clock is the monotonic one: just after, nothing to send
  // (on the wall clock the value would look decades old).
  assert.equal(changedStates(state).length, 0);
  assert.equal(changedStates(state, performance.now() + 15 * 60_000 + 1).length, 1);
  clearStateCache();
});
