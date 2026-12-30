// -----------------------------------------------------------------------------
// The stop table (gtfs/) and the script that generates it.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fold,
  isStopCode,
  kindOfLine,
  lineKind,
  normalizeRoute,
  searchStops,
  stopByCode,
  stopsNear,
} from '../src/api/stops.js';
import { buildRoutes, buildStops } from '../scripts/update-stops.mjs';
import { NETWORK } from '../src/network.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a stop number gives its name and its position', () => {
  const stop = stopByCode('11511');
  assert.equal(stop.name, 'Plac Rodła');
  assert.ok(Math.abs(stop.lat - 53.432) < 0.002 && Math.abs(stop.lon - 14.555) < 0.003);
  assert.equal(stopByCode(' 11511 '), stop);
  assert.equal(stopByCode('1151'), null);
  assert.equal(stopByCode('99999'), null);
  assert.equal(isStopCode('99999'), true);
  for (const code of ['1151', '115111', 'RKAP71', '11511/', '11511\n', ''])
    assert.equal(isStopCode(code), false, JSON.stringify(code));
});

test('the shipped table: a number per pole, every line a tram or a bus', () => {
  const { stops } = JSON.parse(read('gtfs/stops.json'));
  assert.ok(stops.length > 1400, `${stops.length} stops`);
  for (const [code, name, lat, lon] of stops) {
    assert.ok(isStopCode(code), code);
    assert.ok(name.length > 0, code);
    assert.ok(lat > 53 && lat < 54 && lon > 14 && lon < 15.2, `${code}: ${lat}, ${lon}`);
  }
  assert.equal(new Set(stops.map(([code]) => code)).size, stops.length);
  const { routes } = JSON.parse(read('gtfs/routes.json'));
  assert.ok(Object.keys(routes).length > 80);
  assert.ok(Object.values(routes).every((kind) => ['tram', 'bus'].includes(kind)));
});

test('the kind of a line: tram, bus, or unknown', () => {
  assert.equal(lineKind('3'), 'tram');
  assert.equal(lineKind('75'), 'bus');
  assert.equal(lineKind('523'), 'bus');
  assert.equal(lineKind('9999'), null);
  assert.equal(lineKind('S1'), 'train');
  assert.equal(kindOfLine('skm', '20'), 'train');
  assert.equal(kindOfLine('ferry', '20'), null);
  assert.equal(lineKind('constructor'), null);
});

test('a route is compared without its leading zeros nor its case', () => {
  assert.equal(normalizeRoute(' 075 '), '75');
  assert.equal(normalizeRoute('0'), '0');
  assert.equal(normalizeRoute('b'), 'B');
});

test('the stops near a point come closest first, within the radius', () => {
  const { lat, lon } = stopByCode('11511');
  const near = stopsNear({ lat, lon }, 300);
  assert.ok(near.length > 1);
  assert.ok(near.every((stop) => stop.distance <= 300));
  const distances = near.map((stop) => stop.distance);
  assert.deepEqual(
    distances,
    [...distances].sort((a, b) => a - b),
  );
  assert.equal(near[0].code, '11511');
  assert.equal(near[0].distance, 0);
});

test('the search matches every word of the query, or the number itself', () => {
  const found = searchStops('rodla plac');
  assert.ok(found.some((stop) => stop.code === '11511'));
  assert.ok(found.every((stop) => stop.name.startsWith('Plac Rodła')));
  // "ł" has no decomposition: folded by hand.
  assert.equal(fold('Główny ŁÓDŹ'), 'glowny lodz');
  assert.equal(searchStops('11511')[0].code, '11511');
  assert.deepEqual(searchStops('   '), []);
});

test('the table is generated from the API: no technical stop, no odd number', () => {
  const stop = {
    number: '10112',
    name: ' Turzyn  Dworzec ',
    latitude: 53.42795649,
    longitude: 14.5,
  };
  assert.deepEqual(
    buildStops([
      { ...stop, technical: false },
      { ...stop, number: '10111', technical: false },
      { ...stop, number: '10113', technical: true },
      { ...stop, number: 'X1', technical: false },
      { ...stop, number: '10114', latitude: null, technical: false },
    ]),
    [
      ['10111', 'Turzyn Dworzec', 53.427956, 14.5],
      ['10112', 'Turzyn Dworzec', 53.427956, 14.5],
    ],
  );
  assert.deepEqual(
    buildRoutes([
      { number: 'B', vehicle_type: 'BUS' },
      { number: '3', vehicle_type: 'TRAM' },
    ]),
    { 3: 'tram', B: 'bus' },
  );
});

test('the terms and the attribution travel with the data and every text', () => {
  const url = NETWORK.termsUrl;
  assert.equal(url, 'https://creativecommons.org/publicdomain/zero/1.0/');
  for (const path of ['README.md', 'docs/en.md', 'docs/fr.md', 'THIRD_PARTY_NOTICES.md']) {
    const text = read(path);
    assert.ok(text.includes(url), `${path} lacks the URL of the licence`);
    assert.ok(text.includes(NETWORK.portal), `${path} lacks the page of the source`);
    assert.match(text, /Source ?: ZDiTM Szczecin \(CC0 1\.0\)/, `${path} lacks the attribution`);
  }
  for (const path of ['gtfs/stops.json', 'gtfs/routes.json']) {
    const table = JSON.parse(read(path));
    assert.equal(table.terms, url, `${path} lacks the terms field`);
    assert.match(table.generated, /^\d{4}-\d\d-\d\d$/, `${path} lacks its date`);
  }
});
