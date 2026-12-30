// -----------------------------------------------------------------------------
// Configuration: defaults, type coercion, watch-list mini-syntax, intervals.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  gladysPollFrequency,
  MAX_BOARDS_PER_MINUTE,
  normalizeConfig,
  parseStopEntry,
  stopPlatformId,
  stopPollSeconds,
} from '../src/config.js';

test('an empty configuration gets the defaults and watches the network only', () => {
  const config = normalizeConfig();
  assert.equal(config.departures_poll_frequency, DEFAULT_CONFIG.departures_poll_frequency);
  assert.equal(config.lines_poll_frequency, 300);
  assert.equal(config.language, 'en');
  assert.deepEqual(config.watched, { stops: [], lines: true });
  assert.equal(normalizeConfig({ watch_lines: 'false' }).watched.lines, false);
  assert.equal(config.nearby_stops, 3);
});

test('the stop syntax: number, route filter, custom name', () => {
  assert.deepEqual(parseStopEntry('11511'), { id: '11511', routes: [], name: null });
  assert.deepEqual(parseStopEntry(' 20111 @ 8 | 075 | b : Tram to work '), {
    id: '20111',
    // "075" is the 75: leading zeros are dropped.
    routes: ['8', '75', 'B'],
    name: 'Tram to work',
  });
  // The name may hold an '@': the name is cut first.
  assert.deepEqual(parseStopEntry('11511:Me@home'), { id: '11511', routes: [], name: 'Me@home' });
  assert.equal(parseStopEntry('@24'), null);
});

test('lists accept commas, semicolons and new lines, and drop duplicates', () => {
  const config = normalizeConfig({ stops: '11511;20111@8\n10822, 20111@8; 10822' });
  assert.deepEqual(config.watched.stops.map(stopPlatformId), ['11511', '20111@8', '10822']);
});

test('numbers, booleans and the language are coerced and bounded', () => {
  const config = normalizeConfig({
    departures_poll_frequency: '5',
    lines_poll_frequency: '5',
    max_departures: '9',
    language: 'de',
  });
  assert.equal(config.departures_poll_frequency, 30);
  // The alerts are rebuilt every minute.
  assert.equal(config.lines_poll_frequency, 60);
  const interval = (value) =>
    normalizeConfig({ departures_poll_frequency: value }).departures_poll_frequency;
  assert.equal(interval('abc'), DEFAULT_CONFIG.departures_poll_frequency);
  assert.equal(interval(45), 45);
  assert.equal(interval(99999), 3600);
  assert.equal(config.max_departures, 5);
  assert.equal(config.language, 'en');
});

test('poll frequencies map onto the values the Gladys scheduler accepts', () => {
  assert.equal(gladysPollFrequency(30), 30_000);
  assert.equal(gladysPollFrequency(60), 60_000);
  assert.equal(gladysPollFrequency(300), 60_000);
});

test('many stops are read less often: half of the limit of the API at most', () => {
  const config = normalizeConfig({ departures_poll_frequency: 30 });
  assert.equal(MAX_BOARDS_PER_MINUTE, 50);
  assert.equal(stopPollSeconds(config, 0), 30);
  assert.equal(stopPollSeconds(config, 25), 30);
  assert.equal(stopPollSeconds(config, 26), 32);
  for (const stops of [30, 75, 400]) {
    assert.ok((stops * 60) / stopPollSeconds(config, stops) <= MAX_BOARDS_PER_MINUTE, `${stops}`);
  }
  // A longer interval is kept.
  assert.equal(stopPollSeconds(normalizeConfig({ departures_poll_frequency: 600 }), 100), 600);
});

test('the suggestion counts are bounded, 0 turning them off', () => {
  assert.equal(normalizeConfig({ nearby_stops: '0' }).nearby_stops, 0);
  assert.equal(normalizeConfig({ nearby_stops: 99 }).nearby_stops, 8);
  assert.equal(normalizeConfig({ nearby_stops: 'x' }).nearby_stops, 3);
});
