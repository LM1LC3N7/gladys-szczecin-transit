// -----------------------------------------------------------------------------
// Scene triggers (manifest `scene_triggers`, Gladys >= 5.1.0).
//
// A device feature is a state, and Gladys already knows how to start a scene
// on a state. A scene trigger is the other thing: an event, something that
// HAPPENED between two reads: the trams were just disrupted, the bus crossed
// the "5 minutes away" mark. The core
// matches the event against the filters the scene author configured, and it
// only does equality and membership: every threshold is decided here, and
// travels as a plain value the scene can compare for equality.
//
// Events are computed from consecutive reads of the same device, in the
// poll path (see `pollDevice` in src/devices/index.js):
//   - nothing fires on the first read after a start: there is no transition
//     without a previous value, and a container restart must not announce
//     that the trams "just went back to normal";
//   - a value the feed did not send is not a transition either.
//
// A scheduled time can hide a late bus, or one that is not coming. So a scene
// waits, by default, for a vehicle tracked live; the timetable only counts for
// the scenes that ask for it (`tracking` field). A trip on demand fires
// nothing: it only runs when a rider ordered it.
//
// A failed publication only costs the event: the poll has already published
// its states.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { DEVICE_TYPE as STOP_TYPE } from '../devices/stop.js';
import { DEVICE_TYPE as LINES_TYPE } from '../devices/lineStatus.js';
import { certain } from '../api/board.js';
import { LINE_STATUS } from '../api/lines.js';

const logger = createLogger({ name: 'scenes' });

/** Keys of the `scene_triggers` declared in the manifest. Never rename one. */
export const SCENE_TRIGGERS = {
  DEPARTURE_APPROACHING: 'departure_approaching',
  LINE_STATUS_CHANGED: 'line_status_changed',
};

/**
 * The "minutes before the departure" marks a scene can wait for. They are the
 * options of the `threshold` select of the manifest: test/manifest.test.js
 * keeps both lists identical.
 */
export const DEPARTURE_THRESHOLDS = [1, 2, 3, 5, 10, 15];

/** Values of the `event` field of the line trigger. */
export const LINE_EVENTS = {
  DISRUPTED: 'disrupted',
  RESTORED: 'restored',
  NOTICE: 'notice',
};

/**
 * Which departures a scene counts: the options of the `tracking` select of the
 * manifest. A trigger field cannot be a checkbox (the core refuses it), and the
 * core only compares for equality: a crossing is sent once per value it
 * answers to, and the field is required so that no scene matches both.
 */
export const TRACKING = { LIVE: 'live', ALL: 'all' };

/** How a time is known, for the messages a scene writes. */
const TIMING_LABELS = {
  live: { en: 'tracked live', fr: 'suivi en direct' },
  scheduled: { en: 'scheduled, not tracked', fr: 'prévu, non suivi' },
};

/**
 * Whether a departure is tracked, for the scene variables: a yes/no a
 * condition compares, and the words a message shows.
 * @param {{ realtime: boolean } | undefined} departure
 * @param {string} language
 */
export function timingOf(departure, language) {
  if (!departure) return { realtime: null, timing: '' };
  const label = departure.realtime ? TIMING_LABELS.live : TIMING_LABELS.scheduled;
  return { realtime: departure.realtime, timing: label[language] };
}

/** @type {Map<string, unknown>} previous reading of the network, per blueprint key. */
const previousReadings = new Map();

/**
 * @typedef {{ above: Set<number>, tracked: boolean, fired: Set<string>, seenAt: number }} FollowedRun
 *   `above`: the marks the run was seen above; `tracked`: a vehicle was seen on
 *   it; `fired`: the events already sent; `seenAt` on the monotonic clock
 */
/** @type {Map<string, Map<string, FollowedRun>>} per blueprint key, then run. */
const followedRuns = new Map();

/** A run not listed for this long is over: longer than the longest delay shown. */
export const FORGET_RUN_MS = 3 * 60 * 60_000;

/**
 * Forget where one device stood: the next reading starts afresh (a device in
 * outage, src/devices/outage.js). What was already sent is remembered: the
 * same bus is not announced twice.
 * @param {string} key the blueprint key
 */
export function forgetSceneReading(key) {
  previousReadings.delete(key);
  for (const run of followedRuns.get(key)?.values() ?? []) run.above.clear();
}

/** The same for every device (configuration change). */
export function forgetSceneReadings() {
  for (const key of [...previousReadings.keys(), ...followedRuns.keys()]) forgetSceneReading(key);
}

/** Forget everything, what was sent included (tests). */
export function clearSceneMemory() {
  previousReadings.clear();
  followedRuns.clear();
}

/**
 * The marks the departures of a stop just crossed.
 *
 * A departure is followed by the duty of its vehicle, its day and its
 * scheduled time (`tripId`, src/api/board.js), so the next bus of the same
 * route taking the place of the one that just left is never mistaken for a
 * crossing. Every mark crossed fires, not only the closest one: a stop read
 * every five minutes can go from 11 to 4 in one step, and a scene waiting for
 * "10" is as entitled to run as one waiting for "5". A run never seen above a
 * mark does not fire it: it appeared, it did not approach.
 *
 * A mark fires once per run: an estimate that goes 5, 6, 5 is one bus. Once a
 * run was tracked, its scheduled time says nothing any more: a bus put off by
 * an hour whose tracking stops must not read as about to leave.
 *
 * @param {Map<string, FollowedRun>} runs what is known of the runs, updated
 * @param {{ tripId: string, route: string, minutes: number, realtime: boolean,
 *   onDemand?: boolean }[]} departures
 * @param {number} [now] monotonic clock
 * @returns {{ departure: object, threshold: number, tracking: string, undo: () => void }[]}
 *   `undo`: the event could not be sent, the next read tries again
 */
export function departureCrossings(runs, departures, now = performance.now()) {
  for (const [id, run] of runs) if (now - run.seenAt > FORGET_RUN_MS) runs.delete(id);
  const crossings = [];
  for (const departure of certain(departures)) {
    const run = runs.get(departure.tripId) ?? {
      above: new Set(),
      tracked: false,
      fired: new Set(),
    };
    runs.set(departure.tripId, run);
    run.seenAt = now;
    run.tracked ||= departure.realtime;
    if (run.tracked && !departure.realtime) continue;
    const answersTo = departure.realtime ? [TRACKING.LIVE, TRACKING.ALL] : [TRACKING.ALL];
    for (const threshold of DEPARTURE_THRESHOLDS) {
      if (departure.minutes > threshold) {
        run.above.add(threshold);
        continue;
      }
      if (!run.above.has(threshold)) continue;
      for (const tracking of answersTo) {
        const mark = `${tracking}:${threshold}`;
        if (run.fired.has(mark)) continue;
        run.fired.add(mark);
        crossings.push({ departure, threshold, tracking, undo: () => run.fired.delete(mark) });
      }
    }
  }
  return crossings;
}

/**
 * The line events between two reads: one per line whose status changed.
 *
 * "Unknown" is a hole in the feed, not a status: a line going from disrupted
 * to unknown has not been restored, and one going from unknown to normal was
 * never down.
 *
 * @param {{ lines: { id: string, status: string }[] }} previous
 * @param {{ lines: { id: string, status: string, message: string }[] }} current
 * @returns {{ line: object, event: string }[]}
 */
export function lineEvents(previous, current) {
  const before = new Map((previous?.lines ?? []).map((line) => [line.id, line.status]));
  const events = [];
  for (const line of current?.lines ?? []) {
    const was = before.get(line.id);
    if (!was || was === LINE_STATUS.UNKNOWN || line.status === LINE_STATUS.UNKNOWN) continue;
    if (was === line.status) continue;
    if (line.status === LINE_STATUS.DISRUPTED) {
      events.push({ line, event: LINE_EVENTS.DISRUPTED });
    } else if (line.status === LINE_STATUS.NORMAL) {
      events.push({ line, event: LINE_EVENTS.RESTORED });
    } else if (line.status === LINE_STATUS.NOTICE && was === LINE_STATUS.NORMAL) {
      // A notice after a disruption is the service resuming: the RESTORED
      // event follows once the line is back to normal.
      events.push({ line, event: LINE_EVENTS.NOTICE });
    }
  }
  return events;
}

/**
 * The scene events a read produced, as `{ key, data, undo }`: `key` and `data`
 * ready for `publishSceneEvent`.
 *
 * The `stop` field is a `source: "devices"` select: the core compares the
 * external_id sent here with the device the author picked. The network trigger
 * has no device field (there is one such device) but a `line` select instead.
 *
 * @param {object} blueprint the blueprint that was read
 * @param {string} deviceExternalId
 * @param {string} name the name of the device, for the scene variables
 * @param {unknown} reading the reading that was just made
 * @param {string} language
 * @returns {{ key: string, data: Record<string, string | number | boolean | null>,
 *   undo?: () => void }[]}
 */
function sceneEventsOf(blueprint, deviceExternalId, name, reading, language) {
  if (blueprint.type === LINES_TYPE) {
    const previous = previousReadings.get(blueprint.key);
    previousReadings.set(blueprint.key, reading);
    return lineEvents(previous, reading).map(({ line, event }) => ({
      key: SCENE_TRIGGERS.LINE_STATUS_CHANGED,
      data: {
        line: line.id,
        line_name: line.name[language],
        event,
        message: line.message,
      },
    }));
  }
  if (blueprint.type !== STOP_TYPE) return [];
  if (!followedRuns.has(blueprint.key)) followedRuns.set(blueprint.key, new Map());
  return departureCrossings(followedRuns.get(blueprint.key), reading.departures).map(
    ({ departure, threshold, tracking, undo }) => ({
      key: SCENE_TRIGGERS.DEPARTURE_APPROACHING,
      data: {
        stop: deviceExternalId,
        stop_name: name,
        route: departure.route,
        direction: departure.headsign,
        threshold: String(threshold),
        tracking,
        minutes: departure.minutes,
        ...timingOf(departure, language),
      },
      undo,
    }),
  );
}

/**
 * Remember a fresh reading of a device and fire the scene events it produced.
 *
 * @param {object} gladys
 * @param {object} blueprint
 * @param {string} name the name of the device, for the scene variables
 * @param {unknown} reading what `blueprint.onPoll` returned
 * @param {string} [language]
 */
export async function publishSceneEvents(gladys, blueprint, name, reading, language = 'fr') {
  if (reading === undefined || reading === null) {
    return;
  }
  const events = sceneEventsOf(
    blueprint,
    blueprint.deviceExternalId(gladys),
    name,
    reading,
    language,
  );
  for (const { key, data, undo } of events) {
    try {
      await gladys.publishSceneEvent(key, data);
      logger.info(`Scene event ${key} fired for ${name}`);
    } catch (err) {
      undo?.();
      logger.warn(`Scene event ${key} for ${name} could not be published: ${err.message}`);
    }
  }
}
