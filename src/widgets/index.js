// -----------------------------------------------------------------------------
// Dashboard widgets (manifest `widgets`, Gladys >= 5.1.0).
//
// The devices already put every value on the dashboard, one feature per tile,
// and that is exactly what a departure board is bad at. A widget is a card
// the integration composes itself:
//   - departures   : the board of a stop, soonest first, with the message of
//                    its sign;
//   - line_status  : the trams and the buses, colored, with the operator's
//                    message when they do not run normally.
//
// Each card reads through the same `read` as the poll, and takes the poll's
// last reading while it is younger than the card's own lifetime on the
// dashboard (src/devices/readings.js): a dashboard left open on a tablet must
// not read the operator's API for nothing.
//
// Nothing here throws at the dashboard. A device of the wrong kind, a device
// removed from the watch lists or an API that is down all render as a card
// saying so — an empty or failed widget tells the user nothing.
// -----------------------------------------------------------------------------

import {
  createLogger,
  WIDGET_COLORS,
  WIDGET_TEXT_VARIANTS,
} from '@gladysassistant/integration-sdk';
import {
  DeviceSelectionError,
  deviceName,
  findSelectedBlueprint,
  linesBlueprint,
} from '../devices/index.js';
import { sharedReading } from '../devices/readings.js';
import { DEVICE_TYPE as STOP_TYPE, ON_DEMAND } from '../devices/stop.js';
import { certain } from '../api/board.js';
import { STATUS_LABELS } from '../devices/lineStatus.js';
import { ApiError } from '../api/client.js';
import { LINE_STATUS } from '../api/lines.js';
import { NETWORK } from '../network.js';

const logger = createLogger({ name: 'widgets' });

/** Keys of the `widgets` declared in the manifest. Never rename one. */
export const WIDGET_KEYS = {
  DEPARTURES: 'departures',
  LINE_STATUS: 'line_status',
};

// How long the core may serve a card before pulling it again.
const TTL_SECONDS = {
  [WIDGET_KEYS.DEPARTURES]: 30,
  [WIDGET_KEYS.LINE_STATUS]: 120,
};

// The core waits 15 s for a widget, then shows "data unavailable" until the
// dashboard is reloaded. Past this deadline the card says it is loading, and
// the read keeps going: it is remembered, so the re-pull finds it.
export const PULL_DEADLINE_MS = 9000;
const LOADING_TTL_SECONDS = 15;

// The core caps a status list at ten rows, and a card is read at a glance.
const BOARD_ROWS = 8;
// The content budget of the widget contract (see the SDK's
// validateWidgetContent): a body text holds 300 characters, a heading 40.
const BODY_MAX = 300;
const HEADING_MAX = 40;

const { NEUTRAL, SUCCESS, WARNING, DANGER } = WIDGET_COLORS;

/** Cut a text to a budget, with an ellipsis when it was longer. */
export function truncate(text, max) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Settle with the promise, or with null once the deadline passed.
 * @param {Promise<object>} promise
 * @param {number} deadlineMs
 * @returns {Promise<object|null>}
 */
function withDeadline(promise, deadlineMs) {
  promise.catch((err) => logger.debug(`Widget read failed after the deadline: ${err.message}`));
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** A one-paragraph card, for everything that is not data. */
function messageContent(ttlSeconds, message) {
  return {
    ttl_seconds: ttlSeconds,
    components: [{ type: 'text', variant: WIDGET_TEXT_VARIANTS.BODY, text: message }],
  };
}

const heading = (name) => ({
  type: 'text',
  variant: WIDGET_TEXT_VARIANTS.HEADING,
  // A localized name ({ en, fr }) is cut language by language.
  text:
    typeof name === 'string'
      ? truncate(name, HEADING_MAX)
      : { en: truncate(name.en, HEADING_MAX), fr: truncate(name.fr, HEADING_MAX) },
});

/** A body text, one string or one per language, cut to the budget. */
const body = (text) => ({
  type: 'text',
  variant: WIDGET_TEXT_VARIANTS.BODY,
  text:
    typeof text === 'string'
      ? truncate(text, BODY_MAX)
      : { en: truncate(text.en, BODY_MAX), fr: truncate(text.fr, BODY_MAX) },
});

/**
 * The countdown of one departure as the board displays it.
 * @param {number} minutes
 */
function formatMinutes(minutes) {
  return minutes === 0 ? { en: 'Now', fr: 'À l’arrêt' } : `${minutes} min`;
}

/**
 * The card of a stop: the next departure as a tile, the board below. A trip on
 * demand is a row that says so, never the tile.
 *
 * @param {string} name
 * @param {{ departures: { route: string, minutes: number, delaySeconds?: number,
 *   onDemand?: boolean }[], message: string }} reading
 */
export function departuresContent(name, { departures, message }) {
  const components = [heading(name)];
  if (departures.length === 0) {
    components.push(
      body({
        en: `No upcoming departure.${message ? ` ${message}` : ''}`,
        fr: `Aucun passage à venir.${message ? ` ${message}` : ''}`,
      }),
    );
    return { ttl_seconds: TTL_SECONDS[WIDGET_KEYS.DEPARTURES], components };
  }

  const scheduled = departures.slice(0, BOARD_ROWS).some((departure) => !departure.realtime);
  const [next] = certain(departures);
  if (next) {
    components.push({
      type: 'value',
      value: next.minutes,
      unit: 'min',
      label: routeLabel(next, 24),
      icon: 'clock',
      color: next.realtime ? SUCCESS : NEUTRAL,
    });
  }
  components.push({
    type: 'status',
    items: departures.slice(0, BOARD_ROWS).map((departure) => ({
      label: routeLabel(departure, 40),
      value: formatWait(departure),
      // Green is a vehicle the operator tracks, grey the timetable; a tracked
      // one more than five minutes late is worth a glance before leaving.
      color:
        !departure.realtime || departure.onDemand
          ? NEUTRAL
          : (departure.delaySeconds ?? 0) > 300
            ? WARNING
            : SUCCESS,
    })),
  });
  // Two texts at most in a card, the heading included: what the operator
  // writes on the sign of the stop matters more than the legend.
  if (message) {
    components.push(body(message));
  } else if (scheduled) {
    components.push({
      type: 'text',
      variant: WIDGET_TEXT_VARIANTS.CAPTION,
      text: { en: '~ scheduled time.', fr: '~ horaire prévu.' },
    });
  }
  return { ttl_seconds: TTL_SECONDS[WIDGET_KEYS.DEPARTURES], components };
}

/**
 * "Route 75 → Osiedle Zawadzkiego": the route, and where it goes when the source said so.
 * @param {{ route: string, headsign?: string }} departure
 * @param {number} max the budget of the component
 */
function routeLabel(departure, max) {
  const direction = departure.headsign ? ` → ${departure.headsign}` : '';
  return {
    en: truncate(`Route ${departure.route}${direction}`, max),
    fr: truncate(`Ligne ${departure.route}${direction}`, max),
  };
}

/** A scheduled countdown, marked "~". */
function formatScheduled(minutes) {
  return minutes === 0 ? { en: '~ Now', fr: '~ À l’arrêt' } : `~${minutes} min`;
}

/** The wait of a row, with the mention of a trip on demand. */
function formatWait({ minutes, realtime, onDemand }) {
  const wait = realtime ? formatMinutes(minutes) : formatScheduled(minutes);
  if (!onDemand) return wait;
  return {
    en: `${wait.en ?? wait}, ${ON_DEMAND.en}`,
    fr: `${wait.fr ?? wait}, ${ON_DEMAND.fr}`,
  };
}

const LINE_COLORS = {
  [LINE_STATUS.NORMAL]: SUCCESS,
  [LINE_STATUS.DISRUPTED]: DANGER,
  [LINE_STATUS.NOTICE]: WARNING,
  [LINE_STATUS.UNKNOWN]: NEUTRAL,
};

/**
 * The card of the network: a row for the trams, one for the buses, then the
 * message of each when it does not run normally.
 *
 * @param {{ lines: { id: string, name: { en: string, fr: string }, status: string,
 *   message: string }[] }} status
 */
export function lineStatusContent(status) {
  const components = [heading(NETWORK.linesName)];
  components.push({
    type: 'status',
    items: status.lines.map((line) => ({
      label: line.name,
      value: STATUS_LABELS[line.status],
      color: LINE_COLORS[line.status],
    })),
  });
  // Two texts at most in a card, the heading included: the messages share one,
  // each its part of the budget. A message is in the language of the
  // configuration; the name of the line follows the viewer's.
  const told = status.lines.filter((line) => line.status !== LINE_STATUS.NORMAL && line.message);
  if (told.length > 0) {
    const share = Math.floor((BODY_MAX - 3) / told.length);
    const text = (language, colon) =>
      told
        .map((line) => truncate(`${line.name[language]}${colon} ${line.message}`, share))
        .join(' · ');
    components.push(body({ en: text('en', ':'), fr: text('fr', ' :') }));
  }
  return { ttl_seconds: TTL_SECONDS[WIDGET_KEYS.LINE_STATUS], components };
}

/** The poll's last reading when fresh enough, else one shared read. */
function latestReading(blueprint, config, widgetKey) {
  return sharedReading(blueprint, config, { maxAgeMs: TTL_SECONDS[widgetKey] * 1000 });
}

const RAW_WIDGETS = {
  async [WIDGET_KEYS.DEPARTURES](gladys, { settings, config }) {
    const blueprint = findSelectedBlueprint(gladys, settings.stop, config, STOP_TYPE);
    const reading = await latestReading(blueprint, config, WIDGET_KEYS.DEPARTURES);
    return departuresContent(deviceName(gladys, blueprint, config), reading);
  },

  async [WIDGET_KEYS.LINE_STATUS](gladys, { config }) {
    const blueprint = linesBlueprint(config);
    const status = await latestReading(blueprint, config, WIDGET_KEYS.LINE_STATUS);
    return lineStatusContent(status);
  },
};

/**
 * Handlers of the widgets, by key, with every failure turned into a card that
 * says what is wrong.
 */
export const WIDGETS = Object.fromEntries(
  Object.entries(RAW_WIDGETS).map(([key, handler]) => [
    key,
    async (gladys, context, { deadlineMs = PULL_DEADLINE_MS } = {}) => {
      try {
        const content = await withDeadline(handler(gladys, context), deadlineMs);
        if (content === null) {
          logger.info(`Widget ${key}: no answer within ${deadlineMs} ms, serving a loading card`);
          return messageContent(LOADING_TTL_SECONDS, {
            en: 'Reading the data, this takes longer than usual…',
            fr: 'Lecture des données, plus longue que d’habitude…',
          });
        }
        return content;
      } catch (err) {
        if (err instanceof DeviceSelectionError) {
          return messageContent(TTL_SECONDS[key], err.userMessage);
        }
        if (err instanceof ApiError && err.userMessage) {
          logger.warn(`Widget ${key} failed: ${err.message}`);
          return messageContent(TTL_SECONDS[key], err.userMessage);
        }
        logger.warn(`Widget ${key} failed: ${err.message}`);
        return messageContent(TTL_SECONDS[key], {
          en: truncate(`The data could not be read right now (${err.message}).`, BODY_MAX),
          fr: truncate(
            `Les données n’ont pas pu être lues pour l’instant (${err.message}).`,
            BODY_MAX,
          ),
        });
      }
    },
  ]),
);
