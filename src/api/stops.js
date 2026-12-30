// -----------------------------------------------------------------------------
// The stop table of the network: every stop riders can board at, by the number
// written on its sign, with its name and position (gtfs/stops.json), and the
// kind of each line, tram or bus (gtfs/routes.json). Both are generated from
// the operator's API by `npm run update-stops` and shipped with the image: the
// search and the suggestions work at once, without any request.
//
// It answers, without any request:
//   - which stops are near this house            (stopsNear);
//   - which stops match "Plac Rodła"             (searchStops);
//   - which stop is behind the number on a sign  (stopByCode);
//   - whether a line is a tram, a bus or a train (lineKind).
//
// A number the table does not know may be a stop opened since: the board of
// the operator decides (src/api/board.js), not this table.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const DATA_DIR = new URL('../../gtfs/', import.meta.url);

/** @typedef {{ code: string, name: string, lat: number, lon: number }} Stop */

/** @type {{ stops: Stop[], byCode: Map<string, Stop> } | null} */
let table = null;
/** @type {Record<string, string> | null} */
let kinds = null;

/** The stop table, read on first use (100 KB of JSON: not at import time). */
function loadStops() {
  if (!table) {
    const raw = JSON.parse(readFileSync(new URL('stops.json', DATA_DIR), 'utf8'));
    const stops = raw.stops.map(([code, name, lat, lon]) => ({ code, name, lat, lon }));
    table = { stops, byCode: new Map(stops.map((stop) => [stop.code, stop])) };
  }
  return table;
}

/**
 * The stop behind a number, or null when the table does not know it.
 * @param {string} code
 * @returns {Stop | null}
 */
export function stopByCode(code) {
  return loadStops().byCode.get(String(code).trim()) ?? null;
}

/** Whether a text has the shape of a stop number: five digits, all of them (2026-12). */
export function isStopCode(code) {
  return /^\d{5}$/.test(String(code));
}

/**
 * The kind of a line by its number: `tram`, `bus`, or `train` for the SKM, the
 * suburban trains (S1, S2…: the API documents the kind and lists no such line
 * on 2026-12-30); null for a line the table does not know.
 * @param {string} number
 * @returns {'tram' | 'bus' | 'train' | null}
 */
export function lineKind(number) {
  kinds ??= JSON.parse(readFileSync(new URL('routes.json', DATA_DIR), 'utf8')).routes;
  const key = String(number);
  const kind = Object.hasOwn(kinds, key) ? kinds[key] : null;
  return kindOfLine(kind, key);
}

/**
 * The kind of a line, out of the kind the API gives it (null: unknown).
 * @param {string | null} kind
 * @param {string} number
 */
export function kindOfLine(kind, number) {
  if (kind === 'tram' || kind === 'bus') return kind;
  return kind === 'skm' || /^S\d+$/i.test(number) ? 'train' : null;
}

/**
 * A route as a filter compares it: upper case ("b" is the B), without
 * leading zeros ("075" is the 75).
 * @param {string} route
 */
export function normalizeRoute(route) {
  return String(route ?? '')
    .trim()
    .replace(/^0+(?=.)/, '')
    .toUpperCase();
}

/**
 * Distance in meters between two points (haversine): enough precision to sort
 * the stops of a neighborhood.
 */
export function distanceMeters(a, b) {
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(6_371_000 * 2 * Math.asin(Math.sqrt(h)));
}

/**
 * The stops within `radiusMeters` of a point, closest first.
 * @param {{ lat: number, lon: number }} point
 * @param {number} radiusMeters
 * @returns {(Stop & { distance: number })[]}
 */
export function stopsNear(point, radiusMeters) {
  // A cheap box first: a degree of latitude is 111 km everywhere.
  const dLat = radiusMeters / 111_320;
  const dLon = radiusMeters / (111_320 * Math.cos((point.lat * Math.PI) / 180));
  return loadStops()
    .stops.filter(
      (stop) => Math.abs(stop.lat - point.lat) <= dLat && Math.abs(stop.lon - point.lon) <= dLon,
    )
    .map((stop) => ({ ...stop, distance: distanceMeters(point, stop) }))
    .filter((stop) => stop.distance <= radiusMeters)
    .sort((a, b) => a.distance - b.distance);
}

/**
 * Lower case, without accents nor punctuation: "Dworzec Główny" matches
 * "dworzec glowny". The Polish "ł" has no decomposition: it is folded by hand.
 */
export function fold(text) {
  return String(text)
    .replace(/[łŁ]/g, (letter) => (letter === 'ł' ? 'l' : 'L'))
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .toLowerCase()
    .trim();
}

/**
 * The stops whose name holds every word of the query, or whose code is the
 * query: "plac rodla", "11511", "rodla plac".
 * @param {string} query
 * @param {{ limit?: number }} [options]
 * @returns {Stop[]}
 */
export function searchStops(query, { limit = 8 } = {}) {
  const words = fold(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const exact = stopByCode(query);
  const folded = words.join(' ');
  // The best answers first: the stop named exactly so
  // ("Plac Rodła"), then the names that start with the query, then the others.
  const rank = (stop) => {
    const name = fold(stop.name);
    if (name === folded) return 0;
    return name.startsWith(folded) ? 1 : 2;
  };
  const matches = loadStops()
    .stops.filter((stop) => {
      if (stop === exact) return false;
      const name = ` ${fold(stop.name)} `;
      return words.every((word) => name.includes(` ${word}`));
    })
    .map((stop) => ({ stop, rank: rank(stop) }))
    .sort((a, b) => a.rank - b.rank || a.stop.name.localeCompare(b.stop.name, 'pl'))
    .map(({ stop }) => stop);
  return [...(exact ? [exact] : []), ...matches].slice(0, limit);
}
