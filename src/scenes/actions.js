// -----------------------------------------------------------------------------
// Scene actions (manifest `scene_actions`, Gladys >= 5.1.0).
//
// An operation a scene author places in a scene, whose outputs the following
// actions can read — "when I leave home, tell me when the next 75 comes", "at
// 7:30, send me the status of the trams". Each one does a FRESH read:
// a scene runs at a moment the author chose, and handing it the reading of the
// last poll (up to an interval old) would answer a question nobody asked.
//
// Throwing fails this action only: the scene logs it and continues. An empty
// board is not a failure, it is an answer (count = 0). A trip on demand is only
// written in the summary: nobody may have ordered it.
// -----------------------------------------------------------------------------

import { findSelectedBlueprint, linesBlueprint } from '../devices/index.js';
import { DEVICE_TYPE as STOP_TYPE, formatSummary, summaryRows } from '../devices/stop.js';
import { certain } from '../api/board.js';
import { STATUS_LABELS } from '../devices/lineStatus.js';
import { recordReading } from '../devices/readings.js';
import { normalizeRoute } from '../api/stops.js';
import { timingOf } from './triggers.js';

/** Keys of the `scene_actions` declared in the manifest. Never rename one. */
export const SCENE_ACTION_KEYS = {
  GET_NEXT_DEPARTURES: 'get_next_departures',
  GET_LINE_STATUS: 'get_line_status',
};

/**
 * The result of a read, its error replaced by the explanation written for the
 * user when it has one: the scene log shows the message of the error.
 * @template T
 * @param {() => Promise<T>} read
 * @param {string} language
 * @returns {Promise<T>}
 */
async function readable(read, language) {
  try {
    return await read();
  } catch (err) {
    if (err?.userMessage) {
      throw new Error(err.userMessage[language] ?? err.userMessage.en, { cause: err });
    }
    throw err;
  }
}

export const SCENE_ACTIONS = {
  async [SCENE_ACTION_KEYS.GET_NEXT_DEPARTURES](gladys, { fields, config }) {
    const route = normalizeRoute(fields.route);
    const { departures } = await readable(async () => {
      const blueprint = findSelectedBlueprint(gladys, fields.stop, config, STOP_TYPE);
      const reading = await blueprint.read(config, { route });
      // The board of one route is not the one the widget shows.
      if (!route) recordReading(blueprint.key, reading);
      return reading;
    }, config.language);
    const sure = certain(departures);
    const [next, following] = sure;
    return {
      route: next?.route ?? '',
      direction: next?.headsign ?? '',
      minutes: next?.minutes ?? null,
      ...timingOf(next, config.language),
      following_minutes: following?.minutes ?? null,
      following_realtime: following?.realtime ?? null,
      summary: formatSummary(summaryRows(departures, config.max_departures), config.language),
      count: sure.length,
    };
  },

  async [SCENE_ACTION_KEYS.GET_LINE_STATUS](gladys, { fields, config }) {
    const status = await readable(async () => {
      const blueprint = linesBlueprint(config);
      const reading = await blueprint.read(config);
      recordReading(blueprint.key, reading);
      return reading;
    }, config.language);
    const line = status.lines.find((candidate) => candidate.id === String(fields.line ?? ''));
    if (!line) {
      throw new Error(`Unknown line "${fields.line}"`);
    }
    return {
      line_name: line.name[config.language],
      status: line.status,
      status_label: STATUS_LABELS[line.status][config.language],
      message: line.message,
      normal: line.status === 'normal',
    };
  },
};
