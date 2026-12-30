// -----------------------------------------------------------------------------
// Integration configuration.
//
// The values come from the `config_schema` declared in
// `gladys-assistant-integration.json`: Gladys renders the form, the SDK fetches
// the result (`gladys.getConfig()`) and notifies every change through
// `gladys.onConfigUpdated()`.
//
// This module owns the defaults, forces the types (a form may send strings)
// and parses the "list of things to watch" fields into the structures the
// device modules consume.
// -----------------------------------------------------------------------------

import { NETWORK } from './network.js';
import { normalizeRoute } from './api/stops.js';

// Defaults: they MUST stay consistent with the `default` values declared in the
// `config_schema` of the manifest (test/manifest.test.js enforces it).
export const DEFAULT_CONFIG = {
  // --- What to watch --------------------------------------------------------
  // How many of the stops closest to the house are proposed in the Discovery
  // screen (src/devices/suggestions.js). 0 turns the suggestion off.
  nearby_stops: 3,
  stops: '',
  watch_lines: true,

  // --- Refresh intervals, in seconds ---------------------------------------
  // Gladys drives the refresh: each device is published with a
  // `poll_frequency` the core scheduler understands (see gladysPollFrequency
  // below — the core only schedules up to one tick a minute), and the ticks
  // that fall inside the configured interval are dropped by the integration.
  // Departures are countdowns: one read a minute per watched stop. The status
  // of the network changes a few times a day: every 5 minutes.
  departures_poll_frequency: 60,
  lines_poll_frequency: 300,

  // --- Misc -----------------------------------------------------------------
  max_departures: 3,
  language: NETWORK.defaultLanguage,
};

// Below 30 s a countdown in minutes brings nothing more, and the open data is
// shared; above one hour a "real-time" sensor stops being real-time.
export const MIN_POLL_FREQUENCY = 30;
/** The alerts are rebuilt every minute: reading them faster brings nothing new. */
export const MIN_LINES_POLL_FREQUENCY = NETWORK.alerts.rebuildMs / 1000;
const MAX_POLL_FREQUENCY = 3600;

/** Languages the text features can be published in. */
export const LANGUAGES = ['fr', 'en'];

// The intervals Gladys itself knows how to schedule (`DEVICE_POLL_FREQUENCIES`
// in the core), in MILLISECONDS. Publishing a `poll_frequency` outside this
// list makes the core reject the WHOLE `POST /discovered_device` batch with a
// 400, which leaves the Discovery screen empty.
export const GLADYS_POLL_FREQUENCIES_MS = [1000, 2000, 10000, 15000, 30000, 60000];

/**
 * The interval Gladys is asked to poll a device at, for a configured refresh
 * interval expressed in seconds: the fastest tick that stays under it (60 s
 * for anything above a minute). The extra ticks are dropped by `dueForRead`
 * in src/devices/pollSchedule.js, so the operator still sees one read per
 * configured interval.
 *
 * @param {number} seconds configured refresh interval
 * @returns {number} a value of GLADYS_POLL_FREQUENCIES_MS
 */
export function gladysPollFrequency(seconds) {
  const wanted = Number(seconds) * 1000;
  const supported = GLADYS_POLL_FREQUENCIES_MS.filter((frequency) => frequency <= wanted);
  return supported.length > 0 ? Math.max(...supported) : Math.min(...GLADYS_POLL_FREQUENCIES_MS);
}

/**
 * Clamp a refresh interval to the accepted range, falling back to the default
 * when the form sent something unusable (empty string, NaN...).
 * @param {unknown} value raw value from the config form
 * @param {number} fallback default declared in the manifest
 * @param {number} [min] the shortest interval of this source, in seconds
 * @returns {number} a refresh interval in seconds
 */
export function normalizePollFrequency(value, fallback, min = MIN_POLL_FREQUENCY) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(MAX_POLL_FREQUENCY, Math.max(min, Math.round(parsed)));
}

/**
 * The most boards read a minute, all stops together: half of what the API
 * allows an address (100 requests a minute), the rest being for the widgets,
 * the scenes and whatever else the house reads there.
 */
export const MAX_BOARDS_PER_MINUTE = 50;

/**
 * The refresh interval of each stop, in seconds: the configured one, longer
 * when so many stops are watched that they would pass the limit of the API.
 * @param {{ departures_poll_frequency: number }} config
 * @param {number} stops how many stops are polled
 */
export function stopPollSeconds(config, stops) {
  return Math.max(
    config.departures_poll_frequency,
    Math.ceil((stops * 60) / MAX_BOARDS_PER_MINUTE),
  );
}

/** The most suggestions: beyond that, the Discovery screen is a list to read. */
export const MAX_NEARBY = 8;

/**
 * A count of suggestions, bounded to 0..MAX_NEARBY.
 * @param {unknown} value
 * @param {number} fallback
 */
function normalizeCount(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) ? Math.min(MAX_NEARBY, Math.max(0, parsed)) : fallback;
}

/**
 * A boolean field, which a form may send as a string.
 * @param {unknown} value
 * @param {boolean} fallback
 */
function normalizeBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return value === true || value === 'true' || value === 1 || value === '1';
}

/**
 * Split a user-provided list. Accepts commas, semicolons and newlines so the
 * user can paste a column from a spreadsheet as easily as a one-liner.
 * @param {unknown} raw
 * @returns {string[]} trimmed, non-empty entries
 */
function splitList(raw) {
  if (typeof raw !== 'string') {
    return [];
  }
  return raw
    .split(/[,;\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Parse a watched stop.
 *
 * Syntax: `<stop code>[@<route>[|<route>...]][:<custom name>]`
 *   - `11511`                    every line calling at pole 11511
 *   - `11511@3`                  only line 3
 *   - `11511@3|10`               lines 3 and 10
 *   - `11511@3:Tram to work`     only line 3, displayed as "Tram to work"
 *
 * The stop code is the 5-digit number of the pole. One that does not exist is
 * kept as typed, and reported unknown by its first read.
 *
 * @param {string} entry one raw entry of the `stops` field
 * @returns {{ id: string, routes: string[], name: string | null } | null}
 */
export function parseStopEntry(entry) {
  // The custom name is free text and may itself contain '@': cut on ':' first.
  const separatorIndex = entry.indexOf(':');
  const target = separatorIndex === -1 ? entry : entry.slice(0, separatorIndex);
  const name = separatorIndex === -1 ? null : entry.slice(separatorIndex + 1).trim() || null;

  const [rawId, rawRoutes] = target.split('@');
  const id = rawId.trim();
  if (id.length === 0) {
    return null;
  }

  const routes = (rawRoutes ?? '')
    .split('|')
    .map(normalizeRoute)
    .filter((route) => route.length > 0);

  return { id, routes, name };
}

/**
 * Keep the first entry of each identity: the same stop listed twice with the
 * same filter would be two blueprints publishing to one device.
 * @template T
 * @param {T[]} entries
 * @param {(entry: T) => string} identity
 * @returns {T[]}
 */
function uniqueBy(entries, identity) {
  const seen = new Set();
  return entries.filter((entry) => {
    const key = identity(entry);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** The identity of a watched stop: its id and its route filter. */
export function stopPlatformId(stop) {
  return stop.routes.length > 0 ? `${stop.id}@${stop.routes.join('|')}` : stop.id;
}

/**
 * Merge the user config with the defaults and pre-parse the watch lists, so
 * the rest of the code never deals with `undefined` nor with raw strings.
 * @param {Record<string, unknown>} raw config returned by the SDK
 */
export function normalizeConfig(raw = {}) {
  const config = {
    ...DEFAULT_CONFIG,
    ...raw,
    watch_lines: normalizeBoolean(raw.watch_lines, DEFAULT_CONFIG.watch_lines),
    nearby_stops: normalizeCount(raw.nearby_stops, DEFAULT_CONFIG.nearby_stops),
    departures_poll_frequency: normalizePollFrequency(
      raw.departures_poll_frequency,
      DEFAULT_CONFIG.departures_poll_frequency,
    ),
    lines_poll_frequency: normalizePollFrequency(
      raw.lines_poll_frequency,
      DEFAULT_CONFIG.lines_poll_frequency,
      MIN_LINES_POLL_FREQUENCY,
    ),
    max_departures: Math.min(
      5,
      Math.max(1, Math.round(Number(raw.max_departures ?? DEFAULT_CONFIG.max_departures)) || 1),
    ),
    language: LANGUAGES.includes(raw.language) ? raw.language : DEFAULT_CONFIG.language,
  };

  // Pre-parsed watch lists, consumed by src/devices/index.js.
  config.watched = {
    stops: uniqueBy(splitList(config.stops).map(parseStopEntry).filter(Boolean), stopPlatformId),
    lines: config.watch_lines,
  };

  return config;
}
