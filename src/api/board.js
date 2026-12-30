// -----------------------------------------------------------------------------
// The departure board of a stop, from the operator's API (version 2): the next
// departures, each with its scheduled time, its estimated time, and whether a
// vehicle is tracked. A scheduled departure is marked "~" by the devices.
//
// What the answers taught (2026-12-30), and what follows from it:
//
//   - a board holds a NUMBER of departures, not a span: ten of them are ten
//     minutes at a busy stop. A line that is not on a full board may still
//     come, so "no departure" is only said by a board that is not full, or by
//     the one of the next 22 hours (`limit=0`), read when the first is not
//     enough and kept for a while;
//   - a board is sorted by estimated time. A departure of an older board of 22
//     hours that the short one should list by now, and does not, is late or
//     withdrawn: that board is read again, and until then the departure stays;
//   - the lines 904 and 908 only run when a rider ordered the trip by phone
//     (`on_demand`): shown as such, never counted as a certain departure;
//   - `gtfs_id` does not follow a departure: the same run was seen under two
//     ids 50 s apart, and one id on two runs of a board. The duty of the
//     vehicle (`service`) with the scheduled time does;
//   - two buses of one line may leave a stop at the same minute (the 73 at
//     60526): two departures, never merged;
//   - a departure of the past that is still listed is a vehicle at the stop
//     (`departing_now`);
//   - an answer that is not a board (web page, no date, no list) is an error
//     with a message, never "no departure".
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { ApiError, readApi, UNKNOWN_STOP_MESSAGE, UNREADABLE_MESSAGE } from './client.js';
import { sourceKey } from './http.js';
import { NETWORK } from '../network.js';
import { isStopCode, normalizeRoute, stopByCode } from './stops.js';
import { boundMessage, flattenText } from './text.js';

const logger = createLogger({ name: 'board' });

/**
 * Departures asked for: 30 are half an hour at the busiest stop, past the
 * longest mark a scene waits for (15 min); more when a route filter leaves
 * some of them out.
 */
export const BOARD_LIMIT = 30;
export const FILTERED_BOARD_LIMIT = 50;
/** The `limit` that asks for the next 22 hours. */
const WHOLE = 0;
/** The most departures read of a board (650 in 22 hours at the busiest stop seen). */
const MAX_DEPARTURES = 5_000;

/** The API lets its boards be kept 10 s (`Cache-Control: max-age=10`). */
export const BOARD_MAX_AGE_MS = 10_000;
/**
 * The board of 22 hours is only used past the end of the short one: what it
 * says is at least minutes away, a quarter of an hour of age changes nothing.
 */
export const WHOLE_MAX_AGE_MS = 15 * 60_000;
/** The same once the short board contradicts it: a departure it lists is late. */
export const WHOLE_RECHECK_MS = 2 * 60_000;

/** A board dated earlier than this is not real time any more: the read fails. */
export const DEAD_BOARD_SECONDS = 10 * 60;
/** A board dated further ahead than this: the clock of this machine is late. */
export const FUTURE_BOARD_SECONDS = 5 * 60;

/** A departure this far in the past is a vehicle that has left. */
const DEPARTED_GRACE_SECONDS = 30;
/** The same for one the operator says is at the stop. */
export const DEPARTING_GRACE_SECONDS = 10 * 60;
/** A departure last listed this close to leaving, then not listed, has left. */
export const LEAVING_SECONDS = 60;

/**
 * The delays believed, in seconds: beyond them the estimate is not about a
 * vehicle on its way, and the departure shows its scheduled time.
 */
export const MAX_DELAY_SECONDS = 2 * 3600;
export const MIN_DELAY_SECONDS = -15 * 60;

/** The longest route and headsign read; the rest is cut. */
const MAX_ROUTE = 16;
const MAX_HEADSIGN = 200;

/** An ISO date of the API as POSIX seconds, or null. */
function seconds(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * One departure of the API, or null when it lacks its line or its time.
 * @param {any} entry
 */
function parseDeparture(entry) {
  const route = String(entry?.line?.number ?? '')
    .trim()
    .slice(0, MAX_ROUTE);
  const times = entry?.departure_time;
  const scheduled = seconds(times?.scheduled);
  if (!route || scheduled === null) return null;
  const estimated = seconds(times.estimated);
  const delay = estimated === null ? null : estimated - scheduled;
  const realtime =
    times.real_time === true &&
    delay !== null &&
    delay <= MAX_DELAY_SECONDS &&
    delay >= MIN_DELAY_SECONDS;
  const { trip } = entry;
  return {
    route,
    headsign: flattenText(trip?.headsign?.short || trip?.headsign?.long).slice(0, MAX_HEADSIGN),
    tripId: [trip?.start_date, trip?.service, route, scheduled].join('_'),
    time: realtime ? estimated : scheduled,
    // Where the operator sorts it, whatever is believed of its delay.
    order: estimated ?? scheduled,
    onDemand: entry.line.on_demand === true,
    delaySeconds: realtime ? delay : undefined,
    realtime,
    atStop: times.departing_now === true,
    canceled: times.canceled === true,
  };
}

/**
 * The `data` of a board as the integration reads it.
 * @param {any} data
 * @param {number} limit the number of departures asked for (0: 22 hours)
 */
export function parseBoard(data, limit) {
  const timestamp = seconds(data?.updated_at);
  const entries = data?.departures;
  const departures = Array.isArray(entries)
    ? entries.slice(0, MAX_DEPARTURES).map(parseDeparture).filter(Boolean)
    : null;
  // A list whose every departure is unreadable is not an empty one.
  if (timestamp === null || !departures || (entries.length > 0 && departures.length === 0)) {
    throw new ApiError('The board cannot be read', { userMessage: UNREADABLE_MESSAGE });
  }
  const messages = Array.isArray(data.messages) ? data.messages : [];
  return {
    timestamp,
    name: flattenText(data.stop?.name),
    departures,
    // A full board may leave out what comes next.
    full: limit !== WHOLE && entries.length >= limit,
    message: boundMessage(
      messages
        .slice(0, 20)
        .map((text) => (typeof text === 'string' ? flattenText(text) : ''))
        .filter(Boolean)
        .join(' '),
    ),
  };
}

/** @typedef {ReturnType<typeof parseBoard>} Board */

/** The boards read, by stop and limit; `mono` on the monotonic clock. @type {Map<string, { mono: number, board: Board }>} */
const boards = new Map();
/** The boards being read. @type {Map<string, Promise<Board>>} */
const inFlight = new Map();
/**
 * When each departure was last said to leave by a short board, by stop: what
 * tells a bus gone from one put off. @type {Map<string, Map<string, number>>}
 */
export const lastListed = new Map();

/** Forget the boards (configuration change, tests). */
export function clearBoards() {
  boards.clear();
  inFlight.clear();
  lastListed.clear();
}

/** Remember when the departures of a short board leave, for an hour past it. */
function rememberListed(code, board) {
  const times = lastListed.get(code) ?? new Map();
  for (const [tripId, time] of times) {
    if (time < board.timestamp - 3600) times.delete(tripId);
  }
  for (const { tripId, order } of board.departures) times.set(tripId, order);
  lastListed.set(code, times);
}

/** What a 404 says: this stop does not exist, or the API is gone. */
function refusalFor(code) {
  return (status, body) => (/stop not found/i.test(body) ? UNKNOWN_STOP_MESSAGE(code) : null);
}

/** What a failure of the board of 22 hours pauses: that board only. */
export const wholePauseKey = (code) => `${sourceKey(NETWORK.api.boardUrl(code, WHOLE))}#22h`;

async function readBoard(code, limit) {
  const data = await readApi(NETWORK.api.boardUrl(code, limit), {
    label: `Board ${code}`,
    refusal: refusalFor(code),
    // The heavy board failing says nothing of the short one, nor the reverse.
    pauseKey: limit === WHOLE ? wholePauseKey(code) : undefined,
  });
  const board = parseBoard(data, limit);
  if (limit !== WHOLE) rememberListed(code, board);
  logger.debug(`Board ${code} (limit ${limit}): ${board.departures.length} departure(s)`);
  return board;
}

/**
 * The board of a stop: the one just read when it is recent enough, once for
 * concurrent askers.
 * @param {string} code
 * @param {number} limit
 * @param {number} mono the monotonic clock
 * @param {number} [maxAge] how old the board may be, in ms
 * @returns {Promise<Board>}
 */
async function getBoard(code, limit, mono, maxAge = BOARD_MAX_AGE_MS) {
  const key = `${code}|${limit}`;
  const last = boards.get(key);
  if (last && mono - last.mono >= 0 && mono - last.mono < maxAge) return last.board;
  let promise = inFlight.get(key);
  if (!promise) {
    promise = readBoard(code, limit)
      .then((board) => {
        // Not after a `clearBoards` that happened meanwhile.
        if (inFlight.get(key) === promise) boards.set(key, { mono, board });
        return board;
      })
      .finally(() => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      });
    inFlight.set(key, promise);
  }
  return promise;
}

/**
 * Refuse a board whose date says nothing about now.
 * @param {Board} board
 * @param {number} nowSeconds
 */
function checkDate(board, nowSeconds) {
  const age = nowSeconds - board.timestamp;
  if (age <= DEAD_BOARD_SECONDS && age >= -FUTURE_BOARD_SECONDS) return;
  const minutes = Math.round(Math.abs(age) / 60);
  throw new ApiError(`The board is dated ${minutes} min ${age > 0 ? 'ago' : 'ahead'}`, {
    userMessage:
      age > 0
        ? {
            en: `The Szczecin departure board has not been updated for ${minutes} min: no departure is shown.`,
            fr: `Le tableau des passages de Szczecin n’est plus mis à jour depuis ${minutes} min : aucun passage n’est affiché.`,
          }
        : {
            en: `The Szczecin departure board is dated ${minutes} min in the future: check the clock of the machine running Gladys.`,
            fr: `Le tableau des passages de Szczecin est daté de ${minutes} min dans le futur : vérifiez l’horloge de la machine de Gladys.`,
          },
    lastingMessage:
      age > 0
        ? {
            en: 'The Szczecin departure board is not updated any more: no departure is shown.',
            fr: 'Le tableau des passages de Szczecin n’est plus mis à jour : aucun passage n’est affiché.',
          }
        : {
            en: 'The Szczecin departure board is dated in the future: check the clock of the machine running Gladys.',
            fr: 'Le tableau des passages de Szczecin est daté dans le futur : vérifiez l’horloge de la machine de Gladys.',
          },
  });
}

/** Whether the route filter of a stop keeps a departure. */
function isWatched({ route }, stop) {
  return stop.routes.length === 0 || stop.routes.includes(normalizeRoute(route));
}

/** The departures that run whether or not somebody books them. */
export const certain = (departures) => departures.filter(({ onDemand }) => !onDemand);

/**
 * The departures of a board still to come, soonest first, route filter
 * applied, canceled ones left out.
 * @param {{ departures: Board['departures'] }} board
 * @param {{ routes: string[] }} stop
 * @param {number} nowSeconds
 */
function upcoming(board, stop, nowSeconds) {
  const seen = new Set();
  return board.departures
    .filter((departure) => {
      if (departure.canceled || seen.has(departure.tripId)) return false;
      seen.add(departure.tripId);
      const grace = departure.atStop ? DEPARTING_GRACE_SECONDS : DEPARTED_GRACE_SECONDS;
      if (departure.time < nowSeconds - grace) return false;
      return isWatched(departure, stop);
    })
    .sort((a, b) => a.time - b.time)
    .map(({ route, headsign, tripId, time, delaySeconds, realtime, onDemand, atStop }) => ({
      route,
      headsign,
      tripId,
      time,
      minutes: Math.max(0, Math.floor((time - nowSeconds) / 60)),
      delaySeconds,
      realtime,
      onDemand,
      // Past its time and not said to be at the stop: a scene is not told late.
      gone: time < nowSeconds && !atStop,
    }));
}

/**
 * What the board of 22 hours adds to the short one: the departures the short
 * one does not list (canceled and gone ones are listed there: settled).
 *
 * Read after the short board, it is right about all of them. Read before, it
 * is right past the end of the short board (the very minute of its end
 * included: a full board may cut there). A departure it puts earlier should be
 * on the short board: unless it was about to leave when last seen there, it was
 * put off, or withdrawn. It is `doubtful`: not before the end of the short
 * board, at a time nobody knows any more.
 *
 * @param {Board} whole
 * @param {Board} board
 * @param {{ id: string, routes: string[] }} stop
 * @param {number} nowSeconds
 */
function missingFrom(whole, board, stop, nowSeconds) {
  const listed = new Set(board.departures.map(({ tripId }) => tripId));
  const end = board.departures.reduce((last, { order }) => Math.max(last, order), 0);
  const known = [];
  const doubtful = [];
  for (const departure of whole.departures) {
    if (listed.has(departure.tripId)) continue;
    if (whole.timestamp >= board.timestamp || departure.order >= end) {
      known.push(departure);
      continue;
    }
    const times = lastListed.get(stop.id);
    const last = times?.get(departure.tripId) ?? Infinity;
    if (
      departure.order >= whole.timestamp &&
      last > nowSeconds + LEAVING_SECONDS &&
      !departure.canceled &&
      isWatched(departure, stop)
    ) {
      doubtful.push({ ...departure, time: end, realtime: false, delaySeconds: undefined });
      // Put off: the time it was last listed at is not that of its departure.
      times?.delete(departure.tripId);
    }
  }
  return { known, doubtful };
}

/**
 * The departures of the next 22 hours the short board lacks. The board kept is
 * read again as soon as it is in doubt; while it cannot be, the doubtful
 * departures stay, as scheduled ones: never "no departure" for a late bus.
 */
async function laterDepartures(board, stop, nowSeconds, mono) {
  let missing = missingFrom(
    await getBoard(stop.id, WHOLE, mono, WHOLE_MAX_AGE_MS),
    board,
    stop,
    nowSeconds,
  );
  if (missing.doubtful.length > 0) {
    try {
      const whole = await getBoard(stop.id, WHOLE, mono, WHOLE_RECHECK_MS);
      missing = missingFrom(whole, board, stop, nowSeconds);
    } catch (err) {
      logger.debug(`Stop ${stop.id}: the 22 hours not read again: ${err.message}`);
    }
  }
  return upcoming({ departures: [...missing.known, ...missing.doubtful] }, stop, nowSeconds);
}

/**
 * The upcoming departures of a watched stop and the message of its sign.
 *
 * @param {{ max_departures: number }} config
 * @param {{ id: string, routes: string[] }} stop
 * @param {{ now?: number, mono?: number }} [options] `now` dates the
 *   countdowns (wall clock), `mono` ages the boards
 * @returns {Promise<{ departures: ReturnType<typeof upcoming>, message: string }>}
 */
export async function fetchDepartures(
  config,
  stop,
  { now = Date.now(), mono = performance.now() } = {},
) {
  if (!isStopCode(stop.id)) {
    throw new ApiError(`Not a stop number: ${stop.id}`, {
      userMessage: UNKNOWN_STOP_MESSAGE(stop.id),
    });
  }
  const nowSeconds = Math.floor(now / 1000);
  const limit = stop.routes.length > 0 ? FILTERED_BOARD_LIMIT : BOARD_LIMIT;
  const board = await getBoard(stop.id, limit, mono);
  checkDate(board, nowSeconds);
  const departures = upcoming(board, stop, nowSeconds);
  if (board.full && certain(departures).length < config.max_departures) {
    try {
      departures.push(...(await laterDepartures(board, stop, nowSeconds, mono)));
      departures.sort((a, b) => a.time - b.time);
    } catch (err) {
      // Nothing certain to show and no way to know: unknown, never "no
      // departure".
      if (certain(departures).length === 0) throw err;
      logger.debug(`Stop ${stop.id}: later departures not read: ${err.message}`);
    }
  }
  return { departures, message: board.message };
}

// --- What a stop is ---------------------------------------------------------

/** What calls at a stop changes with the timetable: a day is plenty. */
const DESCRIPTION_MAX_AGE_MS = 24 * 3600_000;

/** @type {Map<string, { mono: number, value: object }>} */
const descriptions = new Map();

/** Forget the descriptions (tests). */
export function clearDescriptions() {
  descriptions.clear();
}

/**
 * The lines about to call at a stop, each with its directions: what tells
 * "Plac Rodła (107 → Police Rynek)" from the pole across the street. Kept for
 * a day; null when the board cannot be read. No line at all: nothing leaves
 * from there in the next 22 hours.
 *
 * @param {string} code
 * @param {{ mono?: number }} [options]
 * @returns {Promise<{ code: string, name: string,
 *   routes: { route: string, headsigns: string[] }[] } | null>}
 */
export async function describeStop(code, { mono = performance.now() } = {}) {
  const last = descriptions.get(code);
  if (last && mono - last.mono >= 0 && mono - last.mono < DESCRIPTION_MAX_AGE_MS) {
    return last.value;
  }
  let board;
  try {
    board = await getBoard(code, BOARD_LIMIT, mono);
  } catch (err) {
    logger.debug(`Stop ${code} could not be described: ${err.message}`);
    return null;
  }
  const byRoute = new Map();
  for (const { route, headsign } of board.departures) {
    const headsigns = byRoute.get(route) ?? [];
    if (headsign && !headsigns.includes(headsign)) headsigns.push(headsign);
    byRoute.set(route, headsigns);
  }
  const value = {
    code,
    name: stopByCode(code)?.name ?? board.name,
    routes: [...byRoute]
      .map(([route, headsigns]) => ({ route, headsigns }))
      .sort((a, b) => a.route.localeCompare(b.route, 'en', { numeric: true })),
  };
  descriptions.set(code, { mono, value });
  return value;
}

/**
 * "5 → Krzekowo, 7 → Turkusowa": the lines of a stop with their directions.
 * @param {{ routes: { route: string, headsigns: string[] }[] } | null} description
 */
export function formatRoutes(description) {
  return (description?.routes ?? [])
    .map(({ route, headsigns }) =>
      headsigns.length > 0 ? `${route} → ${headsigns.join('/')}` : route,
    )
    .join(', ');
}
