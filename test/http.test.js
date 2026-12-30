// -----------------------------------------------------------------------------
// src/api/http.js: the pauses of a failing source (429, 5xx, no answer), their
// copy in /data, and the bounded body reads.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearPauses,
  loadPauses,
  MAX_BODY_BYTES,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  pausedFor,
  pauseFor,
  readBody,
  readBodyText,
  request,
  resetPauseStore,
  ResponseTooLargeError,
  retryAfterMs,
  setDataDir,
  setHttpClock,
  SourcePausedError,
  stopPauses,
} from '../src/api/http.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import { ApiError, clearRefusals, readApi, readFeed } from '../src/api/client.js';
import { NETWORK } from '../src/network.js';

const FEED = NETWORK.alerts.url;
const LIST = NETWORK.api.stopsUrl;

/** A clock that only moves when told: monotonic and wall apart. */
function manualClock({ mono = 1_000, wall = Date.UTC(2026, 11, 8, 12) } = {}) {
  const clock = {
    mono,
    wall,
    monotonic: () => clock.mono,
    now: () => clock.wall,
    advance(ms) {
      clock.mono += ms;
      clock.wall += ms;
    },
  };
  return clock;
}

let clock;
beforeEach(async () => {
  await resetPauseStore();
  clock = manualClock();
  setHttpClock(clock);
  clearRefusals();
});
afterEach(async () => {
  restoreFetch();
  setHttpClock();
  setDataDir('/data');
  await resetPauseStore();
});

/** The pause of the whole API: the key of a 429. */
const keyPause = () => pausedFor(NETWORK.api.limitKey);

test('a 503 pauses its source for a minute, doubling, at most 6 hours', async () => {
  const calls = stubFetch({ 'gtfs-rt-alerts': { status: 503, body: 'down' } });
  const response = await request(FEED);
  assert.equal(response.status, 503);
  assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
  // Paused: nothing is sent.
  await assert.rejects(request(FEED), SourcePausedError);
  assert.equal(calls.length, 1);
  clock.advance(PAUSE_MIN_MS);
  await request(FEED);
  assert.equal(calls.length, 2);
  assert.equal(pausedFor(FEED), 2 * PAUSE_MIN_MS);
  assert.equal(pauseFor(1, null), PAUSE_MIN_MS);
  assert.equal(pauseFor(3, null), 4 * PAUSE_MIN_MS);
  assert.equal(pauseFor(30, null), PAUSE_MAX_MS);
  assert.equal(pauseFor(1, 10 * PAUSE_MAX_MS), PAUSE_MAX_MS);
});

test('a pause stops only its own source: the stops still answer', async () => {
  const calls = stubFetch({
    'gtfs-rt-alerts': { status: 429, body: '' },
    '/api/v2/stops': '<html></html>',
  });
  await request(FEED);
  await assert.rejects(request(FEED), SourcePausedError);
  const list = await request(LIST);
  assert.equal(list.status, 200);
  assert.equal(pausedFor(LIST), 0);
  assert.equal(calls.length, 2);
});

test('Retry-After is kept: seconds, or a date read against the server Date', async () => {
  stubFetch({
    'gtfs-rt-alerts': { status: 429, body: '', headers: { 'Retry-After': '900' } },
  });
  await request(FEED);
  assert.equal(pausedFor(FEED), 900_000);

  assert.equal(retryAfterMs('120', null, 0), 120_000);
  // Our clock is 10 minutes late on the server's: its Date decides.
  const serverNow = Date.UTC(2026, 11, 8, 12, 10);
  assert.equal(
    retryAfterMs(
      new Date(serverNow + 300_000).toUTCString(),
      new Date(serverNow).toUTCString(),
      Date.UTC(2026, 11, 8, 12),
    ),
    300_000,
  );
  // Without a readable Date, against ours.
  assert.equal(
    retryAfterMs(
      new Date(Date.UTC(2026, 11, 8, 12, 5)).toUTCString(),
      'nope',
      Date.UTC(2026, 11, 8, 12),
    ),
    300_000,
  );
  assert.equal(retryAfterMs('soon', null, 0), null);
  assert.equal(retryAfterMs('', null, 0), null);
  assert.equal(retryAfterMs('-5', null, 0), null);
});

test('a short Retry-After never shortens the growing pause', async () => {
  stubFetch({
    'gtfs-rt-alerts': { status: 503, body: '', headers: { 'Retry-After': '1' } },
  });
  await request(FEED);
  assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
});

test('no answer pauses too; an answer lifts the pause and its count', async () => {
  let fail = true;
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    if (fail) throw new TypeError('fetch failed');
    return new Response(new Uint8Array([1]), { status: 200 });
  };
  try {
    await assert.rejects(request(FEED), /fetch failed/);
    assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
    clock.advance(PAUSE_MIN_MS);
    fail = false;
    await request(FEED);
    assert.equal(pausedFor(FEED), 0);
    // The count starts again from one minute.
    fail = true;
    await assert.rejects(request(FEED));
    assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = real;
  }
});

test('a 404 does not pause: it is not the server struggling', async () => {
  stubFetch({ 'gtfs-rt-alerts': { status: 404, body: '' } });
  await request(FEED);
  assert.equal(pausedFor(FEED), 0);
});

test('the wall clock jumping neither lifts nor stretches a pause', async () => {
  stubFetch({ 'gtfs-rt-alerts': { status: 503, body: '' } });
  await request(FEED);
  clock.wall += 24 * 3600_000;
  assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
  clock.wall -= 48 * 3600_000;
  assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
});

test('a paused feed tells the user when the next try is, and sends nothing', async () => {
  const calls = stubFetch({ 'gtfs-rt-alerts': { status: 503, body: '<html>busy</html>' } });
  await assert.rejects(readFeed(FEED, { label: 'Feed' }), ApiError);
  await assert.rejects(readFeed(FEED, { label: 'Feed' }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.match(err.userMessage.en, /Next try in 1 min/);
    assert.match(err.userMessage.fr, /Prochain essai dans 1 min/);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('a body bigger than the bound is refused, announced or streamed', async () => {
  const announced = new Response('x', {
    headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) },
  });
  await assert.rejects(readBody(announced), ResponseTooLargeError);

  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1024));
      if (pulled > 10_000) controller.close();
    },
  });
  await assert.rejects(readBody(new Response(stream), 4096), ResponseTooLargeError);
  // Cut early: far from the 10,000 chunks offered.
  assert.ok(pulled < 20, `read ${pulled} chunks`);

  assert.equal(await readBodyText(new Response('héllo')), 'héllo');
  assert.equal((await readBody(new Response(null))).length, 0);
});

test('an oversized feed is refused, not decoded', async () => {
  stubFetch({ 'gtfs-rt-alerts': new Uint8Array(MAX_BODY_BYTES + 10) });
  await assert.rejects(readFeed(FEED, { label: 'Feed' }), /larger|bytes|big/i);
});

// --- /data ---------------------------------------------------------------------

async function dataDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poznan-pauses-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setDataDir(dir);
  return dir;
}

test('a pause survives a restart, dated on the wall clock', async (t) => {
  const dir = await dataDir(t);
  await loadPauses();
  stubFetch({
    'gtfs-rt-alerts': { status: 429, body: '', headers: { 'Retry-After': '600' } },
  });
  await request(FEED);
  await stopPauses();
  const saved = JSON.parse(await readFile(join(dir, 'pauses.json'), 'utf8'));
  const entry = Object.values(saved.pauses)[0];
  assert.equal(entry.until, clock.wall + 600_000);
  assert.equal(entry.failures, 1);

  // A restart 4 minutes later, on another monotonic origin.
  await resetPauseStore();
  clock.wall += 240_000;
  clock.mono = 5;
  await loadPauses();
  assert.equal(pausedFor(FEED), 360_000);
  // Not a secret, not a URL with a query: only the source path.
  assert.doesNotMatch(JSON.stringify(saved), /\?/);
});

test('a saved pause past its longest end, or malformed, is dropped', async (t) => {
  const dir = await dataDir(t);
  const key = new URL(FEED).origin + new URL(FEED).pathname;
  await writeFile(
    join(dir, 'pauses.json'),
    JSON.stringify({
      version: 1,
      pauses: {
        [key]: { until: clock.wall + PAUSE_MAX_MS + 60_000, failures: 2 },
        [`${key}x`]: { until: 'soon', failures: 1 },
        [`${key}y`]: { until: clock.wall + 60_000, failures: 0.5 },
        [`${key}z`]: { until: clock.wall - 1, failures: 1 },
      },
    }),
  );
  await loadPauses();
  assert.equal(pausedFor(FEED), 0);
  assert.equal(pausedFor(`${FEED}x`), 0);
});

test('/data unreadable, truncated, a folder or too big: no pause, no crash, read again later', async (t) => {
  const dir = await dataDir(t);
  // A truncated file is not ENOENT: a retry is scheduled, never a throw.
  await writeFile(join(dir, 'pauses.json'), '{"version":1,"pau');
  await loadPauses();
  assert.equal(pausedFor(FEED), 0);
  await stopPauses(10);
  await resetPauseStore();

  // A folder in its place (EISDIR).
  const other = await mkdtemp(join(tmpdir(), 'poznan-pauses-dir-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await mkdir(join(other, 'pauses.json'));
  setDataDir(other);
  await loadPauses();
  assert.equal(pausedFor(FEED), 0);
  await stopPauses(10);
  await resetPauseStore();

  // More than 64 KB.
  await writeFile(join(dir, 'pauses.json'), `{"pauses":{},"pad":"${'x'.repeat(70_000)}"}`);
  setDataDir(dir);
  await loadPauses();
  assert.equal(pausedFor(FEED), 0);
  await stopPauses(10);
});

test('a save that cannot be written is only logged; stop never waits without end', async (t) => {
  const dir = await dataDir(t);
  // The file is a folder: the rename fails.
  await mkdir(join(dir, 'pauses.json'));
  await loadPauses();
  stubFetch({ 'gtfs-rt-alerts': { status: 503, body: '' } });
  await request(FEED);
  const started = performance.now();
  await stopPauses(200);
  assert.ok(performance.now() - started < 2_000);
  // The pause still holds in memory.
  assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
});

test('the pauses are cleared between stubs (tests only)', () => {
  clearPauses();
  assert.equal(pausedFor(FEED), 0);
});

test('a body that breaks off pauses its source, growing, although its headers came', async () => {
  const realFetch = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async () => {
    sent += 1;
    // The headers come, then the body is cut (a reset, or the timeout).
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.error(new DOMException('The operation was aborted', 'TimeoutError'));
      },
    });
    return new Response(body, { status: 200 });
  };
  try {
    await assert.rejects(readBody(await request(FEED)), /aborted/);
    assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
    await assert.rejects(request(FEED), SourcePausedError);
    assert.equal(sent, 1);
    clock.advance(PAUSE_MIN_MS);
    await assert.rejects(readBody(await request(FEED)), /aborted/);
    assert.equal(pausedFor(FEED), 2 * PAUSE_MIN_MS, 'a second body cut in a row doubles');
    assert.equal(pausedFor(LIST), 0, 'the other path is not touched');
  } finally {
    globalThis.fetch = realFetch;
  }
  // A body read whole forgets the count.
  clock.advance(2 * PAUSE_MIN_MS);
  stubFetch({ 'gtfs-rt-alerts': 'ok' });
  await readBody(await request(FEED));
  restoreFetch();
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('reset'));
        },
      }),
    );
  try {
    await assert.rejects(readBody(await request(FEED)), /reset/);
    assert.equal(pausedFor(FEED), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an oversized body is not a failure of the source: no pause', async () => {
  stubFetch({ 'gtfs-rt-alerts': new Uint8Array(32) });
  await assert.rejects(readBody(await request(FEED), 8), ResponseTooLargeError);
  assert.equal(pausedFor(FEED), 0);
});

test('a 429 of the API pauses all of it, not the alerts; another refusal its own stop only', async () => {
  const [one, two] = ['11511', '20111'].map((code) => NETWORK.api.boardUrl(code, 20));
  const get = (url) => readApi(url, { label: 'Board' });
  let limited = true;
  const calls = stubFetch({
    '/11511': () =>
      limited ? { status: 429, body: '', headers: { 'Retry-After': '90' } } : { data: 1 },
    '/20111': { data: 2 },
    'gtfs-rt-alerts': new Uint8Array(1),
  });
  await assert.rejects(get(one), (err) => /limits the number/.test(err.userMessage.en));
  await assert.rejects(get(two), (err) => {
    assert.match(err.userMessage.fr, /Prochain essai dans 2 min/);
    return err instanceof ApiError;
  });
  assert.equal(calls.length, 1, 'the other stop is not asked');
  await readFeed(FEED, { label: 'Alerts' });
  clock.advance(90_000);
  limited = false;
  assert.equal(await get(two), 2);
  assert.equal(await get(one), 1);

  // A 503 on one board: the other boards are read.
  stubFetch({ '/11511': { status: 503, body: '' }, '/20111': { data: 2 } });
  await assert.rejects(get(one), ApiError);
  assert.equal(await get(two), 2);
});

test('the heavy board pauses alone, except when the address is gone', async () => {
  const url = (limit) => NETWORK.api.boardUrl('11511', limit);
  const get = (limit) =>
    readApi(url(limit), { label: 'Board', pauseKey: limit === 0 ? 'heavy' : undefined });
  let status = 503;
  let calls = stubFetch({ 'limit=0': () => ({ status, body: '' }), 'limit=50': { data: 50 } });
  await assert.rejects(get(0), ApiError);
  assert.equal(await get(50), 50);
  // The good answer of the short one does not lift the pause of the heavy one.
  await assert.rejects(get(0), /paused/);
  assert.equal(calls.length, 2);
  // Gone: for both.
  clock.advance(PAUSE_MIN_MS);
  status = 404;
  await assert.rejects(get(0), ApiError);
  assert.equal(pausedFor(url(50)), PAUSE_MIN_MS);
  // The short one failing holds the heavy one too: one address, one server.
  calls = stubFetch({ 'limit=50': { status: 503, body: '' }, 'limit=0': { data: 0 } });
  await assert.rejects(get(50), ApiError);
  await assert.rejects(get(0), /paused/);
  assert.equal(calls.length, 1);
});

test('an answer of the API without data is unreadable, whatever is asked', async () => {
  for (const body of ['<html></html>', '{}', '{"data":null}', 'null']) {
    stubFetch({ '/api/v2/stops': { status: 200, body } });
    await assert.rejects(
      readApi(LIST, { label: 'Stops' }),
      (err) => err instanceof ApiError && /unreadable/.test(err.userMessage.en),
      body,
    );
  }
});

test('boards refused together are one failure, not a pause of hours', async () => {
  stubFetch({ '/api/v2/': { status: 429, body: '' } });
  const codes = Array.from({ length: 10 }, (_, index) => String(11511 + index));
  await Promise.allSettled(
    codes.map((code) => readApi(NETWORK.api.boardUrl(code, 20), { label: 'Board' })),
  );
  assert.equal(keyPause(), PAUSE_MIN_MS);
  // Refused again after the pause: the second failure in a row, twice as long.
  clock.advance(PAUSE_MIN_MS);
  await assert.rejects(readApi(LIST, { label: 'Stops' }));
  assert.equal(keyPause(), 2 * PAUSE_MIN_MS);
});

test('an answer sent before a 429 does not lift its pause', async () => {
  let answer;
  const real = globalThis.fetch;
  globalThis.fetch = (url) =>
    String(url).includes('11511')
      ? new Promise((resolve) => {
          answer = () => resolve(new Response('{"data":1}'));
        })
      : Promise.resolve(new Response('', { status: 429 }));
  try {
    const slow = readApi(NETWORK.api.boardUrl('11511', 20), { label: 'Board' });
    await assert.rejects(readApi(LIST, { label: 'Stops' }));
    answer();
    await slow;
    assert.equal(keyPause(), PAUSE_MIN_MS);
  } finally {
    globalThis.fetch = real;
  }
});

/** The next requests, answered when told, by the order they were sent in. */
function heldFetch(t) {
  const real = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  const answers = [];
  globalThis.fetch = () => new Promise((resolve) => answers.push(resolve));
  return answers;
}
const cutBody = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new TypeError('terminated'));
      },
    }),
  );
const boardOf = (limit, pauseKey) =>
  readApi(NETWORK.api.boardUrl('11511', limit), { label: 'Board', pauseKey });

test('the boards of one stop cut together are one failure, and the pause still grows', async (t) => {
  const answers = heldFetch(t);
  const url = NETWORK.api.boardUrl('11511', 30);
  // With and without a line filter: two reads of one address.
  for (const minutes of [1, 2, 4]) {
    const reads = Promise.allSettled([boardOf(30), boardOf(50)]);
    assert.equal(answers.length, 2);
    for (const answer of answers.splice(0)) answer(cutBody());
    assert.ok((await reads).every(({ status }) => status === 'rejected'));
    assert.equal(pausedFor(url), minutes * PAUSE_MIN_MS);
    clock.advance(minutes * PAUSE_MIN_MS);
  }
});

test('the board of 22 hours cut counts apart from the short one', async (t) => {
  const answers = heldFetch(t);
  const heavy = 'https://heavy.test/22h';
  const url = NETWORK.api.boardUrl('11511', 30);
  for (const minutes of [1, 2]) {
    const reads = Promise.allSettled([boardOf(0, heavy), boardOf(30)]);
    const [whole, short] = answers.splice(0);
    whole(cutBody());
    short(new Response('{"data":1}'));
    await reads;
    assert.equal(pausedFor(heavy), minutes * PAUSE_MIN_MS);
    assert.equal(pausedFor(url), 0);
    clock.advance(minutes * PAUSE_MIN_MS);
  }
});

test('a Retry-After is neither lifted nor shortened by the requests already on their way', async (t) => {
  const answers = heldFetch(t);
  const url = NETWORK.api.boardUrl('11511', 30);
  const reads = Promise.allSettled([boardOf(30), boardOf(50), boardOf(50)]);
  const [first, second, third] = answers.splice(0);
  first(new Response('', { status: 503, headers: { 'Retry-After': '3600' } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pausedFor(url), 3_600_000);
  clock.advance(1_000);
  second(new Response('{"data":1}'));
  third(new Response('', { status: 503 }));
  await reads;
  assert.equal(pausedFor(url), 3_599_000);

  // Asked again once it is over, a good answer lifts it and its count.
  clock.advance(3_599_000);
  const good = boardOf(30);
  answers.shift()(new Response('{"data":1}'));
  await good;
  const bad = boardOf(30);
  answers.shift()(new Response('', { status: 503 }));
  await assert.rejects(bad);
  assert.equal(pausedFor(url), PAUSE_MIN_MS);
});

test('a board refused each time before the others are served does not make the pause grow', async (t) => {
  const answers = heldFetch(t);
  const url = NETWORK.api.boardUrl('11511', 30);
  // A 500 pauses the stop, a 429 the whole API.
  for (const [status, paused] of [
    [500, () => pausedFor(url)],
    [429, keyPause],
  ]) {
    for (const minutes of [1, 2, 2, 2]) {
      const reads = Promise.allSettled([boardOf(30), boardOf(50)]);
      const [first, second] = answers.splice(0);
      first(new Response('', { status }));
      await new Promise((resolve) => setImmediate(resolve));
      second(new Response('{"data":1}'));
      await reads;
      // The pause itself is kept.
      assert.equal(paused(), minutes * PAUSE_MIN_MS);
      clock.advance(minutes * PAUSE_MIN_MS);
    }
    clearPauses();
  }
});

test('a pause read from /data holds against an older answer, and goes on growing', async (t) => {
  await dataDir(t);
  const url = NETWORK.api.boardUrl('11511', 30);
  for (const good of [false, true]) {
    await loadPauses();
    const answers = heldFetch(t);
    const failed = boardOf(30);
    answers.shift()(new Response('', { status: 503 }));
    await assert.rejects(failed);
    await stopPauses();
    await resetPauseStore();

    // Sent before /data was read, answered after.
    const early = boardOf(30);
    await loadPauses();
    answers.shift()(new Response('{"data":1}'));
    await early;
    assert.equal(pausedFor(url), PAUSE_MIN_MS);
    clock.advance(PAUSE_MIN_MS);
    if (good) {
      const read = boardOf(30);
      answers.shift()(new Response('{"data":1}'));
      await read;
    }
    const again = boardOf(30);
    answers.shift()(new Response('', { status: 503 }));
    await assert.rejects(again);
    assert.equal(pausedFor(url), (good ? 1 : 2) * PAUSE_MIN_MS);
    await stopPauses();
    await resetPauseStore();
    clock.advance(2 * PAUSE_MIN_MS);
  }
});
