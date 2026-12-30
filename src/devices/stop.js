// -----------------------------------------------------------------------------
// Device type: STOP
//
// One device per stop the user watches (typed in the configuration, suggested
// near the house, or created from an earlier suggestion). Read-only, refreshed
// by polling at `departures_poll_frequency` (departures are countdowns: they
// are only useful while fresh), from the board of the stop (src/api/board.js).
// A scheduled time is marked "~".
//
// Features, for each of the N next departures (N = `max_departures`):
//   - "Departure n"        : minutes to wait     (duration sensor)
//   - "Departure n route"  : "75"                (text sensor)
// plus one "Next departures" text feature summarizing the board
// ("75 3 min · 75 11 min · 53 ~14 min"), handy for a dashboard tile or a chat
// answer, and one "Stop message" with what the operator writes on the sign of
// the stop (a detour, a closed street), in Polish, empty most of the time.
//
// A trip on demand only runs when a rider ordered it by phone: it is written in
// the summary, with that mention, and is never one of the "Departure n", on
// which a scene may count.
//
// None of them keeps an history, and the states that did not move are not even
// published (see stateCache.js): a countdown re-read every minute is the one
// value whose past is worth nothing and whose storage cost is the highest.
// -----------------------------------------------------------------------------

import {
  createLogger,
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
} from '@gladysassistant/integration-sdk';
import { gladysPollFrequency, stopPlatformId, stopPollSeconds } from '../config.js';
import { TEXT_FEATURE_RANGE } from './featureRange.js';
import { changedStates } from './stateCache.js';
import { publishDeviceStates } from './publish.js';
import { certain, fetchDepartures } from '../api/board.js';
import { stopByCode } from '../api/stops.js';
import { NETWORK } from '../network.js';

export const DEVICE_TYPE = 'transit-stop';

const logger = createLogger({ name: DEVICE_TYPE });

// The countdown of "no departure": a sentinel rather than an empty value.
export const NO_DEPARTURE_MINUTES = 999;

/** Feature key of the n-th departure countdown (n starts at 1). */
export const departureFeatureKey = (rank) => `departure_${rank}`;
/** Feature key of the n-th departure route. */
export const departureRouteFeatureKey = (rank) => `departure_${rank}_route`;
export const SUMMARY_FEATURE = 'departures';
export const MESSAGE_FEATURE = 'message';

/** What is said of a trip on demand, wherever it is shown. */
export const ON_DEMAND = { en: 'on demand, to book', fr: 'à la demande, à réserver' };

const LABELS = {
  en: {
    departure: (rank) => (rank === 1 ? 'Next departure' : `Departure ${rank}`),
    route: (rank) => (rank === 1 ? 'Next departure route' : `Departure ${rank} route`),
    summary: 'Next departures',
    message: 'Stop message',
    none: 'No upcoming departure',
    onDemand: ON_DEMAND.en,
    stop: 'stop',
  },
  fr: {
    departure: (rank) => (rank === 1 ? 'Prochain passage' : `Passage ${rank}`),
    route: (rank) => (rank === 1 ? 'Ligne du prochain passage' : `Ligne du passage ${rank}`),
    summary: 'Prochains passages',
    message: 'Message de l’arrêt',
    none: 'Aucun passage à venir',
    onDemand: ON_DEMAND.fr,
    stop: 'arrêt',
  },
};

/**
 * One-line board: "75 3 min · 75 11 min · 53 ~14 min". A scheduled time (no
 * real-time tracking) carries a "~", a trip on demand its mention.
 * @param {{ route: string, minutes: number, realtime?: boolean, onDemand?: boolean }[]} departures
 * @param {string} language
 */
export function formatSummary(departures, language = 'fr') {
  if (departures.length === 0) {
    return LABELS[language].none;
  }
  return departures
    .map(
      (departure) =>
        `${departure.route} ${departure.realtime === false ? '~' : ''}${departure.minutes} min` +
        (departure.onDemand ? ` (${LABELS[language].onDemand})` : ''),
    )
    .join(' · ');
}

/**
 * The departures a summary writes: the next `max` certain ones, and as many
 * on demand, which never take the place of a certain one.
 * @template {{ onDemand?: boolean }} T
 * @param {T[]} departures soonest first
 * @param {number} max
 * @returns {T[]}
 */
export function summaryRows(departures, max) {
  const left = { certain: max, onDemand: max };
  return departures.filter(({ onDemand }) => (left[onDemand ? 'onDemand' : 'certain'] -= 1) >= 0);
}

/** What every stop device name starts with. */
export const NAME_PREFIX = NETWORK.stopPrefix;

/**
 * Device name when the user did not give one: the network prefix then the
 * place as people know it — the label of a suggestion, else the stop name of
 * the stop table and the code of the pole, which alone tells two poles of one
 * name apart — plus the route filter. A name the user typed is theirs, and
 * published untouched.
 * @param {{ id: string, routes: string[], name: string | null, label?: string }} stop
 * @param {string} language
 */
export function deviceName(stop, language) {
  if (stop.name) {
    return stop.name;
  }
  if (stop.label) {
    return `${NAME_PREFIX}${stop.label}`;
  }
  const routes = stop.routes.length > 0 ? ` (${stop.routes.join(', ')})` : '';
  const known = stopByCode(stop.id)?.name ?? LABELS[language].stop;
  return `${NAME_PREFIX}${known} ${stop.id}${routes}`;
}

/** The summary of a stop whose source has not answered for a while. */
export const NO_DATA_SUMMARY = {
  en: 'No data right now: departures unknown.',
  fr: 'Pas de données pour l’instant : passages inconnus.',
};

/**
 * The blueprint of one watched stop. Built per configured entry (see
 * src/devices/index.js), because how many stops exist is a user decision.
 *
 * @param {{ id: string, routes: string[], name: string | null }} stop
 * @param {number} [polled] how many stops are polled with it: they share the
 *   limit of the API
 */
export function createStopBlueprint(stop, polled = 1) {
  // The route filter is part of the platform id: watching the same stop twice
  // with two different filters must yield two distinct devices.
  const platformId = stopPlatformId(stop);

  return {
    key: `${DEVICE_TYPE}:${platformId}`,
    type: DEVICE_TYPE,
    stop,

    deviceExternalId(gladys) {
      return gladys.externalIds(DEVICE_TYPE, platformId).device;
    },

    pollIntervalMs(config) {
      return stopPollSeconds(config, polled) * 1000;
    },

    buildDevice(gladys, config) {
      const ids = gladys.externalIds(DEVICE_TYPE, platformId);
      const labels = LABELS[config.language];
      const features = [];

      for (let rank = 1; rank <= config.max_departures; rank += 1) {
        features.push({
          name: labels.departure(rank),
          external_id: ids.feature(departureFeatureKey(rank)),
          category: DEVICE_FEATURE_CATEGORIES.DURATION,
          type: DEVICE_FEATURE_TYPES.DURATION.INTEGER,
          unit: DEVICE_FEATURE_UNITS.MINUTES,
          min: 0,
          max: NO_DEPARTURE_MINUTES,
          read_only: true,
          has_feedback: false,
          // A countdown re-read every minute: its history is the shape of
          // every timetable, and would write thousands of rows a day.
          keep_history: false,
        });
        features.push({
          name: labels.route(rank),
          external_id: ids.feature(departureRouteFeatureKey(rank)),
          category: DEVICE_FEATURE_CATEGORIES.TEXT,
          type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
          ...TEXT_FEATURE_RANGE,
          read_only: true,
          has_feedback: false,
          keep_history: false,
        });
      }

      for (const [name, key] of [
        [labels.summary, SUMMARY_FEATURE],
        [labels.message, MESSAGE_FEATURE],
      ]) {
        features.push({
          name,
          external_id: ids.feature(key),
          category: DEVICE_FEATURE_CATEGORIES.TEXT,
          type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
          ...TEXT_FEATURE_RANGE,
          read_only: true,
          has_feedback: false,
          keep_history: false,
        });
      }

      return {
        name: deviceName(stop, config.language),
        external_id: ids.device,
        // Gladys calls onPoll at this interval, in milliseconds, and only
        // accepts the values its own scheduler knows: the configured refresh
        // interval is honored by pollSchedule.js, not by this field.
        poll_frequency: gladysPollFrequency(stopPollSeconds(config, polled)),
        // `should_poll` is what actually schedules the device: the core only
        // inserts it in its poll scheduler when the flag is set at creation.
        should_poll: true,
        params: [
          { name: 'stop_code', value: stop.id },
          { name: 'routes', value: stop.routes.join(',') },
        ],
        features,
      };
    },

    /**
     * The upcoming departures of the stop, soonest first, route filter
     * applied, and the message of its sign: `{ departures, message }`. Shared
     * by the poll, the dashboard widget and the scene action, so the three
     * always agree on what "the next bus" is. With a `route` (normalized), the
     * departures of that route only: asked for as such, since a busy board may
     * be full before it.
     */
    async read(config, { route = '' } = {}) {
      if (!route) return fetchDepartures(config, stop);
      if (stop.routes.length > 0 && !stop.routes.includes(route)) {
        return { departures: [], message: '' };
      }
      return fetchDepartures(config, { ...stop, routes: [route] });
    },

    /**
     * Nothing known: the "no departure" sentinel, no route, and a summary
     * saying the data is missing. Published once by an outage
     * (src/devices/outage.js), so a "2 min" from before it is not left on
     * screen.
     */
    outageStates(gladys, config) {
      const ids = gladys.externalIds(DEVICE_TYPE, platformId);
      const states = [
        {
          device_feature_external_id: ids.feature(SUMMARY_FEATURE),
          text: NO_DATA_SUMMARY[config.language],
        },
        { device_feature_external_id: ids.feature(MESSAGE_FEATURE), text: '' },
      ];
      for (let rank = 1; rank <= config.max_departures; rank += 1) {
        states.push({
          device_feature_external_id: ids.feature(departureFeatureKey(rank)),
          state: NO_DEPARTURE_MINUTES,
        });
        states.push({
          device_feature_external_id: ids.feature(departureRouteFeatureKey(rank)),
          text: '',
        });
      }
      return states;
    },

    async onPoll(gladys, config) {
      const ids = gladys.externalIds(DEVICE_TYPE, platformId);
      const reading = await this.read(config);
      const departures = certain(reading.departures);

      logger.info(`Stop ${platformId}: ${departures.length} departure(s) upcoming`);

      const states = [
        {
          device_feature_external_id: ids.feature(SUMMARY_FEATURE),
          text: formatSummary(
            summaryRows(reading.departures, config.max_departures),
            config.language,
          ),
        },
        { device_feature_external_id: ids.feature(MESSAGE_FEATURE), text: reading.message },
      ];

      for (let rank = 1; rank <= config.max_departures; rank += 1) {
        const departure = departures[rank - 1];
        states.push({
          device_feature_external_id: ids.feature(departureFeatureKey(rank)),
          // A sentinel rather than nothing: a stale "2 min" left over from the
          // last read would read as a bus that is never coming.
          state: departure
            ? Math.min(departure.minutes, NO_DEPARTURE_MINUTES)
            : NO_DEPARTURE_MINUTES,
        });
        states.push({
          device_feature_external_id: ids.feature(departureRouteFeatureKey(rank)),
          text: departure ? departure.route : '',
        });
      }

      const updates = changedStates(states);
      if (updates.length > 0) {
        await publishDeviceStates(gladys, ids.device, updates);
      }
      // The whole board, not the published slice: the scene triggers watch
      // every route of the stop (see src/scenes/triggers.js).
      return reading;
    },
  };
}
