// -----------------------------------------------------------------------------
// Device registry.
//
// The device list is not a static catalog. One device is built per entry of
// three sources, merged by device identity:
//   1. the configuration: the stops the user typed, and the status of the
//      network when it is watched;
//   2. the suggestions: the stops closest to the house
//      (src/devices/suggestions.js);
//   3. the devices the user already created: rebuilt from their own params, so
//      a device keeps refreshing once it stops being suggested, or after the
//      entry that created it was removed from the configuration — the user
//      deletes a device in Gladys, not in a text field.
//
// Each blueprint (src/devices/stop.js, src/devices/lineStatus.js) exposes:
//   - key                        : short identifier, used in logs and caches
//   - type                       : the device type
//   - deviceExternalId(gladys)   : the device external_id, used for dispatch
//   - pollIntervalMs(config)     : the configured refresh interval
//   - buildDevice(gladys, config): the discovery payload sent to Gladys
//   - read(config)               : one fresh read, no publication (the
//                                  widgets and the scene actions use it)
//   - onPoll(gladys, config)     : periodic read, publishes the states and
//                                  returns the reading (the scene triggers
//                                  compare two of them)
//
// Nothing here is controllable: transit data is read-only, so no blueprint
// implements onSetValue.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { createStopBlueprint, DEVICE_TYPE as STOP_TYPE } from './stop.js';
import { createLineStatusBlueprint, DEVICE_TYPE as LINES_TYPE } from './lineStatus.js';
import { dueForRead, forgetRead, readFailed } from './pollSchedule.js';
import { recordReading } from './readings.js';
import { changedStates, forgetDeviceStates } from './stateCache.js';
import { publishDeviceStates, PublishError } from './publish.js';
import { recordReadFailure, recordReadSuccess } from './outage.js';
import { describeStop, formatRoutes } from '../api/board.js';
import { searchStops } from '../api/stops.js';
import { parseStopEntry } from '../config.js';
import { NETWORK } from '../network.js';
import { getSuggestions } from './suggestions.js';
import { forgetSceneReading, publishSceneEvents } from '../scenes/triggers.js';

const logger = createLogger({ name: 'devices' });

/** The value of a device param, as the SDK lists created devices. */
function paramValue(device, name) {
  const param = (device?.params ?? []).find((candidate) => candidate?.name === name);
  return param?.value === undefined || param?.value === null ? undefined : String(param.value);
}

/**
 * The stops behind the devices the user created: each carries its `stop_code`
 * and `routes` params (see `buildDevice` in stop.js). Their name is the one
 * Gladys holds, so it is left null here.
 *
 * @param {object} gladys
 */
export function createdStops(gladys) {
  const stops = [];
  for (const device of gladys?.devices ?? []) {
    const stopCode = paramValue(device, 'stop_code');
    if (!stopCode) continue;
    const routes = paramValue(device, 'routes');
    const stop = parseStopEntry(routes ? `${stopCode}@${routes.split(',').join('|')}` : stopCode);
    if (stop) stops.push(stop);
  }
  return stops;
}

/** Keep the first blueprint of each device: the typed entry wins (its custom name). */
function uniqueBlueprints(blueprints) {
  const seen = new Set();
  return blueprints.filter((blueprint) =>
    seen.has(blueprint.key) ? false : seen.add(blueprint.key),
  );
}

/**
 * Build every blueprint: configuration, suggestions, created devices.
 * @param {object} gladys
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 */
export function buildBlueprints(gladys, config) {
  const created = createdStops(gladys);
  return uniqueBlueprints([
    ...(config.watched.lines ? [createLineStatusBlueprint()] : []),
    // Only the created devices are polled: they share the limit of the API.
    ...[...config.watched.stops, ...getSuggestions().stops, ...created].map((stop) =>
      createStopBlueprint(stop, created.length),
    ),
  ]);
}

/**
 * Build the discovery payload for Gladys.
 * @param {object} gladys
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 */
export function buildDiscoveredDevices(gladys, config) {
  return buildBlueprints(gladys, config).map((blueprint) => blueprint.buildDevice(gladys, config));
}

/**
 * Find the blueprint owning a device, from its external_id.
 * @param {object} gladys
 * @param {{ external_id: string }} device
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 */
export function findBlueprintByDevice(gladys, device, config) {
  return buildBlueprints(gladys, config).find(
    (blueprint) => blueprint.deviceExternalId(gladys) === device.external_id,
  );
}

/**
 * Handle one `device.poll` from the Gladys scheduler (or from the internal
 * refresh loop): route it to the blueprint owning the device, and skip the
 * ticks that arrive before the configured refresh interval has elapsed.
 *
 * The skipping is what keeps the refresh intervals of the configuration
 * meaningful: the core scheduler tops out at one tick a minute, so without it,
 * a line status configured to refresh every 5 minutes would cost a request
 * every minute.
 *
 * @param {object} gladys
 * @param {{ external_id: string }} device
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 */
export async function pollDevice(gladys, device, config) {
  const blueprint = findBlueprintByDevice(gladys, device, config);
  if (!blueprint) {
    // The user removed the entry from the watch list but the device still
    // exists in Gladys: nothing to read, and nothing worth erroring about.
    logger.debug(`onPoll ignored, ${device.external_id} is no longer configured`);
    return;
  }
  const intervalMs = blueprint.pollIntervalMs(config);
  if (!dueForRead(blueprint.key, intervalMs)) {
    logger.debug(`onPoll skipped, ${blueprint.key} was refreshed less than an interval ago`);
    return;
  }
  let reading;
  try {
    reading = await blueprint.onPoll(gladys, config);
  } catch (err) {
    readFailed(blueprint.key, intervalMs);
    // The source did answer when Gladys refuses the states: only Gladys is asked again.
    if (err instanceof PublishError) recordReadSuccess(blueprint.key);
    else await publishOutage(gladys, blueprint, config, err);
    throw err;
  }
  recordReadSuccess(blueprint.key);
  recordReading(blueprint.key, reading);
  await publishSceneEvents(
    gladys,
    blueprint,
    deviceName(gladys, blueprint, config),
    reading,
    config.language,
  );
}

/**
 * Count a failed read and, once the device is in outage (src/devices/outage.js),
 * publish its "unknown" states: the last countdown or line status must not stay on
 * screen as if it were current. Every failed read of the outage says it again, for a
 * Gladys that missed them, with the cause it started with; the state cache keeps the
 * unchanged ones. A long outage drops the approaches a stop was following, so a bus is
 * not announced minutes late. The status of the lines is kept: one that changed
 * meanwhile is still news at the next good read. Never throws: the caller rethrows the
 * read error.
 *
 * @param {object} gladys
 * @param {object} blueprint
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {Error} err
 */
async function publishOutage(gladys, blueprint, config, err) {
  const { entered, inOutage, long, cause } = recordReadFailure(blueprint.key, err);
  if (!inOutage) return;
  if (entered) {
    logger.warn(`${blueprint.key}: no good read for a while, its values are published as unknown`);
  }
  if (long && blueprint.type === STOP_TYPE) forgetSceneReading(blueprint.key);
  if (typeof blueprint.outageStates !== 'function') return;
  try {
    const updates = changedStates(blueprint.outageStates(gladys, config, cause));
    if (updates.length > 0) {
      await publishDeviceStates(gladys, blueprint.deviceExternalId(gladys), updates);
    }
  } catch (publishErr) {
    logger.warn(`${blueprint.key}: unknown states not published: ${publishErr.message}`);
  }
}

/**
 * Read a device the user just created, now, and publish all of it: Gladys
 * dropped whatever was sent before the device existed. An updated device
 * (`readNow: false`) is read when its interval says so, and published whole.
 *
 * @param {object} gladys
 * @param {{ external_id: string }} device
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {{ readNow?: boolean }} [options]
 */
export async function refreshDeviceNow(gladys, device, config, { readNow = true } = {}) {
  const blueprint = findBlueprintByDevice(gladys, device, config);
  if (!blueprint) {
    return;
  }
  forgetDeviceStates(blueprint.deviceExternalId(gladys));
  // An update (a rename, the Discovery "Update" button) is no reason to read
  // the board out of its interval: the states forgotten above are published
  // whole by the next read that is due.
  if (readNow) forgetRead(blueprint.key);
  await pollDevice(gladys, device, config);
}

/**
 * The name the user sees for a device: the one of the created device (the
 * user may have renamed it in Gladys), else the one it is published with.
 *
 * @param {object} gladys
 * @param {object} blueprint
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @returns {string}
 */
export function deviceName(gladys, blueprint, config) {
  const externalId = blueprint.deviceExternalId(gladys);
  const created = (gladys.devices ?? []).find((device) => device.external_id === externalId);
  return created?.name || blueprint.buildDevice(gladys, config).name;
}

/**
 * Error raised when a widget or a scene action points at a device this
 * integration cannot read: nothing chosen, a device whose entry was removed
 * from the watch lists, or a device of another kind (the `source: "devices"`
 * selects list every device of the integration together). It carries the
 * bilingual explanation the widget displays.
 */
export class DeviceSelectionError extends Error {
  /** @param {{ en: string, fr: string }} userMessage */
  constructor(userMessage) {
    super(userMessage.en);
    this.name = 'DeviceSelectionError';
    this.userMessage = userMessage;
  }
}

const KIND_LABELS = {
  [STOP_TYPE]: { en: 'a stop', fr: 'un arrêt' },
  [LINES_TYPE]: { en: 'the network status', fr: 'l’état du réseau' },
};

/**
 * The blueprint behind the device a widget or a scene action was set up with.
 *
 * @param {object} gladys
 * @param {unknown} deviceExternalId the value of the `source: "devices"` field
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @param {string} type the device type the caller reads
 * @returns {object} the blueprint
 * @throws {DeviceSelectionError}
 */
export function findSelectedBlueprint(gladys, deviceExternalId, config, type) {
  const kind = KIND_LABELS[type];
  if (typeof deviceExternalId !== 'string' || deviceExternalId.length === 0) {
    throw new DeviceSelectionError({
      en: `Choose ${kind.en} in the settings.`,
      fr: `Choisissez ${kind.fr} dans les réglages.`,
    });
  }
  const blueprint = findBlueprintByDevice(gladys, { external_id: deviceExternalId }, config);
  if (!blueprint) {
    throw new DeviceSelectionError({
      en: 'This device is no longer in the integration configuration: add it back, or choose another one.',
      fr: 'Cet appareil n’est plus dans la configuration de l’intégration : ajoutez-le à nouveau, ou choisissez-en un autre.',
    });
  }
  if (blueprint.type !== type) {
    throw new DeviceSelectionError({
      en: `This device is ${KIND_LABELS[blueprint.type]?.en ?? 'another kind of device'}: choose ${kind.en}.`,
      fr: `Cet appareil est ${KIND_LABELS[blueprint.type]?.fr ?? 'd’un autre type'} : choisissez ${kind.fr}.`,
    });
  }
  return blueprint;
}

/**
 * The network status blueprint, when the configuration watches it.
 * @param {ReturnType<import('../config.js').normalizeConfig>} config
 * @throws {DeviceSelectionError}
 */
export function linesBlueprint(config) {
  if (!config.watched.lines) {
    throw new DeviceSelectionError({
      en: 'The network is not watched: turn on “Watch the network” in the integration configuration.',
      fr: 'Le réseau n’est pas surveillé : activez « Surveiller le réseau » dans la configuration de l’intégration.',
    });
  }
  return createLineStatusBlueprint();
}

/**
 * Handlers of the manifest actions (the buttons of the Configuration screen).
 */
export const ACTIONS = {
  /**
   * Search a stop by name or number and show the numbers to paste, each with
   * where its lines go: the poles of one place share a name, not a direction.
   */
  async search_stops(gladys, { fields }) {
    const query = String(fields?.query ?? '')
      .trim()
      .slice(0, 100);
    if (query.length < 2) {
      return { en: 'Type at least 2 characters.', fr: 'Saisissez au moins 2 caractères.' };
    }
    const results = searchStops(query);
    if (results.length === 0) {
      return {
        en: `No stop matches "${query}". Try a street name or the 5-digit number of the stop, e.g. "${NETWORK.examples.search}".`,
        fr: `Aucun arrêt ne correspond à « ${query} ». Essayez un nom de rue ou le numéro à 5 chiffres de l’arrêt, ex. « ${NETWORK.examples.search} ».`,
      };
    }
    const lines = [];
    // The boards are only asked for the directions: a stop without them is
    // still worth listing, and a server that fails once is not asked again.
    let answering = true;
    for (const stop of results) {
      const description = answering ? await describeStop(stop.code) : null;
      if (!description) answering = false;
      const routes = formatRoutes(description);
      lines.push(`${stop.code} — ${stop.name}${routes ? ` (${routes})` : ''}`);
    }
    return {
      en: `Paste a number in "Stops" (several: separate with commas):\n${lines.join('\n')}`,
      fr: `Collez un numéro dans « Arrêts » (plusieurs : séparez par des virgules) :\n${lines.join('\n')}`,
    };
  },
};
