// -----------------------------------------------------------------------------
// Synthetic answers of the open data, for the tests: the shape of the API and
// of the alerts feed as seen on 2026-12-30, the content made up.
// -----------------------------------------------------------------------------

import { clearBoards, clearDescriptions } from '../../src/api/board.js';
import { clearRefusals } from '../../src/api/client.js';
import { clearLineStatusMemory } from '../../src/api/lines.js';
import { clearOutages, setOutageListener } from '../../src/devices/outage.js';
import { clearPollSchedule } from '../../src/devices/pollSchedule.js';
import { clearPublishReports } from '../../src/devices/publish.js';
import { clearReadings } from '../../src/devices/readings.js';
import { clearStateCache } from '../../src/devices/stateCache.js';
import { clearSuggestions } from '../../src/devices/suggestions.js';
import { clearSceneMemory } from '../../src/scenes/triggers.js';
import { encodeFeed } from './gtfsRealtimeEncoder.js';

/** Forget everything the integration remembers between two reads. */
export function forgetAll() {
  for (const clear of [
    clearBoards,
    clearDescriptions,
    clearRefusals,
    clearLineStatusMemory,
    clearOutages,
    clearPollSchedule,
    clearPublishReports,
    clearReadings,
    clearStateCache,
    clearSuggestions,
    clearSceneMemory,
  ]) {
    clear();
  }
  setOutageListener(null);
}

/** The path of the boards of a stop. */
export const board = (code) => `/api/v2/departure-boards/${code}?`;
/** The path of its board of 22 hours. */
export const whole = (code) => `/api/v2/departure-boards/${code}?limit=0`;
/** The path of the alerts feed. */
export const ALERTS = '/storage/gtfs/gtfs-rt-alerts.pb';

const iso = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

/**
 * One departure of the API. `minutes` is when it leaves, `delay` (seconds)
 * how late that is; `delay: null` is a departure without a tracked vehicle.
 */
export function departure(
  now,
  {
    minutes = 5,
    delay = 0,
    line = '75',
    headsign = 'Osiedle Zawadzkiego',
    service = '075-01',
    canceled = false,
    departing = false,
    onDemand = false,
    gtfsId = 1000,
  } = {},
) {
  const at = now + minutes * 60_000;
  return {
    line: {
      id: 1,
      number: line,
      type: 'DAY',
      subtype: 'NORMAL',
      vehicle_type: 'BUS',
      on_demand: onDemand,
      disruption: false,
      disruption_url: null,
    },
    trip: {
      service,
      gtfs_id: gtfsId,
      start_date: iso(now).slice(0, 10),
      headsign: { short: headsign, long: `${headsign} - pętla` },
      direction_id: 0,
      route_variant_number: 1,
      accessibility: 1,
      note: null,
    },
    departure_time: {
      scheduled: iso(at - (delay ?? 0) * 1000),
      estimated: iso(at),
      departing_now: departing,
      real_time: delay !== null,
      canceled,
    },
    request_stop: false,
    vehicle: null,
  };
}

/**
 * A server whose boards follow the clock: `runs(ms)` gives the departures at
 * that time (`at`, ms, instead of `minutes`), sorted and cut as the API does.
 * @param {{ now: number }} clock
 * @param {(now: number) => object[]} runs
 */
export function liveBoards(clock, runs) {
  return (url) => {
    const limit = Number(new URL(url).searchParams.get('limit'));
    const { now } = clock;
    const next = runs(now)
      .filter(({ at }) => at >= now)
      .sort((a, b) => a.at - b.at)
      .slice(0, limit || undefined);
    return boardAnswer(
      now,
      next.map(({ at, ...options }) => ({ ...options, minutes: (at - now) / 60_000 })),
    );
  };
}

/** The answer of a board: departures as `departure` options, one duty each. */
export function boardAnswer(now, departures, { messages = [], updated = now, name } = {}) {
  return {
    data: {
      stop: { name: name ?? 'Plac Rodła', number: '11511' },
      departures: departures.map((options, index) =>
        departure(now, { service: `0${index}`, ...options }),
      ),
      messages,
      updated_at: iso(updated),
    },
  };
}

/** The refusal of the API for a stop that does not exist. */
export const UNKNOWN_STOP = { status: 404, body: '{"message":"Stop not found."}' };

/** An alert about a tram line (the 3) or a bus line (the 75). */
export function lineAlert(id, text = 'Tramwaje nie kursują.', extra = {}) {
  return {
    effect: 1, // NO_SERVICE
    severity: 3,
    informedEntities: [{ routeId: id === 'tram' ? '3' : '75' }],
    headerText: [{ text, language: 'pl' }],
    ...extra,
  };
}

/** The alerts feed. */
export function alertsFeed(alerts = [], timestamp = Math.floor(Date.now() / 1000)) {
  return encodeFeed({
    timestamp,
    entities: alerts.map((alert, index) => ({ id: String(index), alert })),
  });
}
