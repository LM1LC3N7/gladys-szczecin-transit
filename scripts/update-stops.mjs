// -----------------------------------------------------------------------------
// Regenerate gtfs/stops.json and gtfs/routes.json from the operator's API
// (`npm run update-stops`, two requests).
//
// Stop numbers are stable but may change (the documentation says so): run this
// script before a release. The technical stops, where nobody boards, are left
// out.
// -----------------------------------------------------------------------------

import { mkdirSync, writeFileSync } from 'node:fs';
import { readApi } from '../src/api/client.js';
import { isStopCode } from '../src/api/stops.js';
import { NETWORK } from '../src/network.js';

/**
 * The stop table: one row per stop number.
 * @param {{ number: string, name: string, latitude: number, longitude: number,
 *   technical: boolean }[]} stops the `data` of the stops endpoint
 * @returns {[string, string, number, number][]} [number, name, lat, lon]
 */
export function buildStops(stops) {
  return stops
    .filter((stop) => !stop.technical && isStopCode(stop.number))
    .filter((stop) => Number.isFinite(stop.latitude) && Number.isFinite(stop.longitude))
    .map((stop) => [
      stop.number,
      String(stop.name).replace(/\s+/g, ' ').trim(),
      Number(stop.latitude.toFixed(6)),
      Number(stop.longitude.toFixed(6)),
    ])
    .sort((a, b) => a[0].localeCompare(b[0], 'en'));
}

/**
 * The kind of each line: number → "tram", "bus", "skm".
 * @param {{ number: string, vehicle_type: string }[]} lines
 */
export function buildRoutes(lines) {
  return Object.fromEntries(
    lines
      .map((line) => [String(line.number), String(line.vehicle_type).toLowerCase()])
      .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })),
  );
}

async function main() {
  const generated = new Date().toISOString().slice(0, 10);
  const { stopsUrl, linesUrl } = NETWORK.api;
  const stops = buildStops(await readApi(stopsUrl, { label: 'Stops' }));
  const routes = buildRoutes(await readApi(linesUrl, { label: 'Lines' }));
  if (stops.length < 1000 || Object.keys(routes).length < 50) {
    throw new Error(`Only ${stops.length} stops, ${Object.keys(routes).length} lines: not written`);
  }
  const terms = NETWORK.termsUrl;
  mkdirSync('gtfs', { recursive: true });
  // One stop per line: the diff of a regeneration then reads stop by stop.
  writeFileSync(
    'gtfs/stops.json',
    `{"generated":"${generated}","source":${JSON.stringify(stopsUrl)},"terms":${JSON.stringify(terms)},"stops":[\n` +
      stops.map((stop) => JSON.stringify(stop)).join(',\n') +
      '\n]}\n',
  );
  writeFileSync(
    'gtfs/routes.json',
    `${JSON.stringify({ generated, source: linesUrl, terms, routes }, null, 1)}\n`,
  );
  console.log(`${stops.length} stops, ${Object.keys(routes).length} lines written to gtfs/`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
