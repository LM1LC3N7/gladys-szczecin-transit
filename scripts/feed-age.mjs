// -----------------------------------------------------------------------------
// Measures the freshness of the open data (not part of the image, not run by
// the CI): one line of CSV per source and per read, on the standard output.
// Meant for one night (23:30-05:00 local), to check that:
//   - the board of a stop stays dated of now and lists the night buses, then
//     the first ones of the morning (never empty nor in error);
//   - the header of the alerts, rebuilt every minute, stays under 15 minutes:
//     older, the network status would read "Unknown" all night;
//   - the header of the trip updates (read here only) keeps moving: a board
//     carries the time of its answer, this one the time of the vehicles.
// It stops by itself; Ctrl-C stops it earlier.
// Run: node scripts/feed-age.mjs [minutes, 1-720] [seconds between reads, 60-3600] [stop]
//   e.g. node scripts/feed-age.mjs 330 120 40221 > feed-age.csv
// -----------------------------------------------------------------------------

import { setTimeout as sleep } from 'node:timers/promises';
import { parseBoard } from '../src/api/board.js';
import { readApi, readFeed } from '../src/api/client.js';
import { decodeAlerts } from '../src/api/gtfsRealtime.js';
import { NETWORK } from '../src/network.js';

function bounded(value, fallback, min, max) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(number)) throw new Error(`"${value}" is not a number`);
  return Math.min(max, Math.max(min, number));
}

const minutes = bounded(process.argv[2], 1, 1, 720);
const interval = bounded(process.argv[3], 120, 60, 3600) * 1000;
// A stop of the night lines 523 and 525.
const stop = process.argv[4] ?? '40221';
const LIMIT = 10;

/** The date of a feed, whatever its entities: the decoder skips the others. */
const header = async (url, label) => {
  const { timestamp, alerts } = decodeAlerts(await readFeed(url, { label }));
  return { timestamp, count: alerts.length, tracked: '' };
};

const SOURCES = {
  board: async () => {
    const board = parseBoard(
      await readApi(NETWORK.api.boardUrl(stop, LIMIT), { label: 'Board' }),
      LIMIT,
    );
    const tracked = board.departures.filter(({ realtime }) => realtime).length;
    return { timestamp: board.timestamp, count: board.departures.length, tracked };
  },
  alerts: () => header(NETWORK.alerts.url, 'Alerts'),
  trips: () => header(NETWORK.alerts.url.replace('alerts.pb', 'trips.pb'), 'Trips'),
};

const end = performance.now() + minutes * 60_000;
console.log('time,source,age_s,count,tracked,error');
for (;;) {
  const started = performance.now();
  for (const [name, read] of Object.entries(SOURCES)) {
    const at = new Date().toISOString();
    try {
      const { timestamp, count, tracked } = await read();
      const age = timestamp ? Math.round(Date.now() / 1000 - timestamp) : '';
      console.log([at, name, age, count, tracked, ''].join(','));
    } catch (err) {
      console.log([at, name, '', '', '', JSON.stringify(err.message)].join(','));
    }
  }
  const next = started + interval;
  if (next >= end) break;
  await sleep(Math.max(0, next - performance.now()));
}
