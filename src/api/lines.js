// -----------------------------------------------------------------------------
// The status of the network, trams and buses, from the operator's
// GTFS-Realtime service alerts.
//
// The feed lists what is wrong, not what is fine: a network no active alert
// speaks of runs normally. An alert counts for the kind (tram, bus) of the
// lines it names; one that names none (a stop, a whole agency), or a line the
// table does not know, counts for both: it is never dropped in silence. The
// alerts of accessibility and the ones without effect are left out.
//
// The status is read from the effect: no service, reduced service and
// significant delays are a disruption; a detour, a moved stop or any other
// effect is a notice worth showing, not an alarm. An alert that names stops or
// trips only is a notice, whatever its effect: a network with one closed stop
// is running. Seen on 2026-12-30: one alert, about the line 101, effect "stop
// moved", its texts in Polish, English, German and Ukrainian.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { ApiError, readFeed, UNREADABLE_MESSAGE } from './client.js';
import {
  ALERT_EFFECT,
  ALERT_SEVERITY,
  decodeAlerts,
  GtfsRealtimeDecodeError,
} from './gtfsRealtime.js';
import { NETWORK } from '../network.js';
import { lineKind } from './stops.js';
import { boundMessage, flattenText } from './text.js';

const logger = createLogger({ name: 'lines' });

/** The lines of the device, from src/network.js. Never rename an id. */
export const LINES = NETWORK.lines;

/** What a line can be doing, from the integration's point of view. */
export const LINE_STATUS = {
  NORMAL: 'normal',
  DISRUPTED: 'disrupted',
  NOTICE: 'notice',
  UNKNOWN: 'unknown',
};

const DISRUPTING_EFFECTS = new Set([
  ALERT_EFFECT.NO_SERVICE,
  ALERT_EFFECT.REDUCED_SERVICE,
  ALERT_EFFECT.SIGNIFICANT_DELAYS,
]);

/**
 * The text of a translated field, in the wanted language, else in English,
 * else in any language at all (a feed may leave the language unset), as one
 * line of plain text.
 *
 * @param {{ language?: string, text?: string }[] | undefined} texts
 * @param {string} language
 * @returns {string}
 */
export function pickText(texts, language) {
  const list = Array.isArray(texts) ? texts : [];
  const byLanguage = (lang) =>
    list.find((entry) => entry?.language?.toLowerCase().startsWith(lang) && entry.text)?.text;
  return flattenText(
    byLanguage(language) ?? byLanguage('en') ?? list.find((entry) => entry?.text)?.text,
  );
}

/**
 * Whether an alert applies now. A missing bound is open, and no period at all
 * means "until removed from the feed".
 * @param {{ activePeriods?: { start?: number, end?: number }[] }} alert
 * @param {number} nowSeconds
 */
export function isActive(alert, nowSeconds) {
  const periods = alert?.activePeriods ?? [];
  if (periods.length === 0) return true;
  return periods.some(
    (period) =>
      (!period.start || period.start <= nowSeconds) && (!period.end || period.end >= nowSeconds),
  );
}

/**
 * The status an alert describes.
 * @param {{ effect?: number, severity?: number }} alert
 * @returns {string} a LINE_STATUS value
 */
export function classifyAlert(alert) {
  if (DISRUPTING_EFFECTS.has(alert?.effect) || alert?.severity === ALERT_SEVERITY.SEVERE) {
    return LINE_STATUS.DISRUPTED;
  }
  return LINE_STATUS.NOTICE;
}

// The worst status wins when a line has several alerts.
const SEVERITY = {
  [LINE_STATUS.UNKNOWN]: 0,
  [LINE_STATUS.NORMAL]: 1,
  [LINE_STATUS.NOTICE]: 2,
  [LINE_STATUS.DISRUPTED]: 3,
};

/**
 * How far ahead of the local clock an alerts header may read (clocks drift a
 * little): beyond, the status is unknown.
 */
export const FUTURE_FEED_SECONDS = 5 * 60;

/**
 * Whether an alert names stops or trips only (no line, no agency, no kind of
 * vehicle): a closed stop, a moved pole, one cancelled run.
 * @param {{ informedEntities?: object[] }} alert
 */
function stopsOrTripsOnly(alert) {
  const entities = alert?.informedEntities ?? [];
  return (
    entities.length > 0 &&
    entities.every(
      (entity) =>
        (entity.stopId || entity.tripId !== undefined) &&
        !entity.routeId &&
        entity.agencyId === undefined &&
        entity.routeType === undefined,
    )
  );
}

/** The kind of a GTFS route_type, basic or extended; null for another one. */
function kindOfType(type) {
  if (type === 0 || (type >= 900 && type < 1000)) return 'tram';
  if (type === 3 || (type >= 700 && type < 800)) return 'bus';
  return null;
}

/**
 * The lines of the device an alert speaks of. The route_id of the feed is the
 * number riders read ("101").
 * @param {{ informedEntities?: object[] }} alert
 * @returns {Set<string>}
 */
export function linesOfAlert(alert) {
  const all = LINES.map(({ id }) => id);
  // The stops an alert lists next to its lines are details of those lines.
  const named = (alert?.informedEntities ?? []).filter(
    ({ routeId, routeType }) => routeId || routeType !== undefined,
  );
  if (named.length === 0) return new Set(all);
  return new Set(
    named.flatMap(({ routeId, routeType }) => {
      const kind = routeId ? lineKind(routeId) : kindOfType(routeType);
      // A line nobody knows here: it may be either.
      return kind ? [kind] : all;
    }),
  );
}

/** The most line numbers written in front of a message. */
const MAX_NUMBERS = 6;

/**
 * A message with the numbers of its lines in front ("101: Stop moved…"), of
 * the wanted kind and unless it already names them.
 * @param {string} message
 * @param {{ informedEntities?: object[] }} alert
 * @param {string} id the line of the device
 */
function withNumbers(message, alert, id) {
  const numbers = [
    ...new Set((alert.informedEntities ?? []).map(({ routeId }) => routeId).filter(Boolean)),
  ]
    .filter((number) => (lineKind(number) ?? id) === id)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const words = new Set(message.split(/[^\p{L}\p{N}]+/u));
  if (numbers.length === 0 || numbers.every((number) => words.has(number))) return message;
  const shown = numbers.slice(0, MAX_NUMBERS).join(', ');
  return `${shown}${numbers.length > MAX_NUMBERS ? '…' : ''}: ${message}`;
}

/**
 * The status of the trams and of the buses out of the decoded alerts.
 *
 * @param {{ timestamp?: number, alerts: object[] }} feed
 * @param {{ language: string, now?: number }} options
 * @returns {{ timestamp: number | undefined,
 *   lines: { id: string, name: { en: string, fr: string }, status: string, message: string }[] }}
 */
export function parseAlerts(feed, { language, now = Date.now() }) {
  const nowSeconds = Math.floor(now / 1000);
  const lines = new Map(
    LINES.map((line) => [line.id, { ...line, status: LINE_STATUS.NORMAL, messages: [] }]),
  );
  for (const alert of feed?.alerts ?? []) {
    if (alert.effect === ALERT_EFFECT.ACCESSIBILITY_ISSUE) continue;
    if (alert.effect === ALERT_EFFECT.NO_EFFECT) continue;
    if (!isActive(alert, nowSeconds)) continue;
    const status = stopsOrTripsOnly(alert) ? LINE_STATUS.NOTICE : classifyAlert(alert);
    const text = pickText(alert.headerText, language) || pickText(alert.descriptionText, language);
    for (const id of linesOfAlert(alert)) {
      const line = lines.get(id);
      if (SEVERITY[status] > SEVERITY[line.status]) line.status = status;
      const message = text && withNumbers(text, alert, id);
      if (message && !line.messages.some((entry) => entry.text === message)) {
        line.messages.push({ status, text: message });
      }
    }
  }
  return {
    timestamp: feed?.timestamp,
    lines: [...lines.values()].map(({ messages, ...line }) => ({
      ...line,
      // The message shown is the one of the status retained.
      message: boundMessage(
        messages
          .filter((entry) => entry.status === line.status)
          .map((entry) => entry.text)
          .join(' · '),
      ),
    })),
  };
}

/**
 * Reads in a row whose header could not be trusted (old, or ahead of now)
 * after which the read fails. Before, every line shows "Unknown" with the
 * cause as its message.
 */
export const UNTRUSTED_HEADER_READS = 3;
let untrustedHeaderReads = 0;

/** Forget the untrusted headers counted (configuration change, tests). */
export function clearLineStatusMemory() {
  untrustedHeaderReads = 0;
}

/**
 * Why a header is not trusted, in both languages, or null.
 * @param {number} timestamp
 * @param {number} nowSeconds
 */
function headerProblem(timestamp, nowSeconds) {
  const age = nowSeconds - timestamp;
  const minutes = Math.round(Math.abs(age) / 60);
  // An old header says nothing about now: an alert removed since, or one
  // added, would not show.
  if (age > NETWORK.alerts.staleSeconds) {
    return {
      en: `The Szczecin alerts have not been updated for ${minutes} min: network status unknown.`,
      fr: `Les alertes de Szczecin ne sont plus mises à jour depuis ${minutes} min : état du réseau inconnu.`,
    };
  }
  // A header ahead of now is a clock nobody can trust: a frozen feed would
  // look fresh for hours.
  if (-age > FUTURE_FEED_SECONDS) {
    return {
      en: `The Szczecin alerts are dated ${minutes} min in the future: network status unknown.`,
      fr: `Les alertes de Szczecin sont datées de ${minutes} min dans le futur : état du réseau inconnu.`,
    };
  }
  return null;
}

/**
 * Decode the alerts feed, refusing one that cannot be told from "no alert": an
 * empty body, or no header timestamp. Read as "Normal", it would fire a false
 * "restored" scene event.
 * @param {Uint8Array} buffer
 */
export function readAlertsFeed(buffer) {
  try {
    if (!buffer || buffer.length === 0) throw new GtfsRealtimeDecodeError('empty alerts feed');
    const feed = decodeAlerts(buffer);
    if (!Number.isInteger(feed.timestamp) || feed.timestamp <= 0) {
      throw new GtfsRealtimeDecodeError('alerts feed without a header timestamp');
    }
    return feed;
  } catch (err) {
    throw new ApiError(err.message, { userMessage: UNREADABLE_MESSAGE });
  }
}

/**
 * Read the current status of the network.
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ now?: number }} [options]
 */
export async function fetchLineStatus(config, { now = Date.now() } = {}) {
  const feed = readAlertsFeed(await readFeed(NETWORK.alerts.url, { label: 'Alerts' }));
  const problem = headerProblem(feed.timestamp, Math.floor(now / 1000));
  if (problem) {
    logger.warn(problem.en);
    untrustedHeaderReads += 1;
    if (untrustedHeaderReads >= UNTRUSTED_HEADER_READS) {
      throw new ApiError('Alerts header not trusted', { userMessage: problem });
    }
    return {
      timestamp: feed.timestamp,
      lines: LINES.map((line) => ({
        ...line,
        status: LINE_STATUS.UNKNOWN,
        message: problem[config.language] ?? problem.en,
      })),
    };
  }
  untrustedHeaderReads = 0;
  const status = parseAlerts(feed, { language: config.language, now });
  logger.debug(`Lines: ${status.lines.map((line) => `${line.id}=${line.status}`).join(', ')}`);
  return status;
}
