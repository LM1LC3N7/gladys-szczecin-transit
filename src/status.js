// -----------------------------------------------------------------------------
// The connection status shown in the Configuration screen of the integration.
//
// For somebody who is not technical, this line IS the user interface: it is
// the one place Gladys shows what the integration is doing. So it never says
// "connected" and stops there — it says what the user has to do next, in the
// order they have to do it:
//   1. nothing to show yet: locate the house in Gladys, or type a stop number;
//   2. devices added, none read yet: the reading is under way;
//   3. devices waiting: open the Discovery tab and press "Add";
//   4. everything added: what is watched, and where the data comes from.
//
// Each message fits in a couple of lines of the Configuration screen.
// -----------------------------------------------------------------------------

import { buildBlueprints } from './devices/index.js';
import { anyReadOnce, outageOf } from './devices/outage.js';
import { getSuggestions } from './devices/suggestions.js';
import { DEVICE_TYPE as STOP_TYPE } from './devices/stop.js';
import { NETWORK } from './network.js';

/**
 * "3 arrêts et l’état du réseau", or its English twin.
 * @param {object[]} blueprints
 */
export function inventory(blueprints) {
  const stops = blueprints.filter(({ type }) => type === STOP_TYPE).length;
  const plural = stops > 1 ? 's' : '';
  const network = blueprints.length > stops;
  const en = stops > 0 ? [`${stops} stop${plural}`] : [];
  const fr = stops > 0 ? [`${stops} arrêt${plural}`] : [];
  if (network) {
    en.push('the network status');
    fr.push('l’état du réseau');
  }
  return { en: en.join(' and '), fr: fr.join(' et ') };
}

const NOTHING_YET = {
  no_location: {
    en: 'To find the stops near you, set the address of your house in Gladys (Settings → Houses), then save this configuration again. Or type a stop number below.',
    fr: 'Pour trouver les arrêts près de chez vous, indiquez l’adresse de votre maison dans Gladys (Paramètres → Maisons), puis enregistrez à nouveau cette configuration. Ou tapez un numéro d’arrêt ci-dessous.',
  },
  no_house: {
    en: 'Gladys did not share the location of your house: type a stop number below, or reinstall the integration and accept the location access.',
    fr: 'Gladys n’a pas partagé la position de votre maison : tapez un numéro d’arrêt ci-dessous, ou réinstallez l’intégration en acceptant l’accès à la position.',
  },
  none: {
    en: 'No Szczecin stop within 600 m of your house: type a stop number below (the “Find a stop” button gives them).',
    fr: 'Aucun arrêt de Szczecin à moins de 600 m de votre maison : tapez un numéro d’arrêt ci-dessous (le bouton « Chercher un arrêt » les donne).',
  },
  disabled: {
    en: 'Nothing to watch yet: type a stop number below, or turn the suggestions near your house back on.',
    fr: 'Rien à surveiller : tapez un numéro d’arrêt ci-dessous, ou réactivez les suggestions près de chez vous.',
  },
};

/**
 * What the status line says, and whether the integration counts as connected.
 *
 * @param {object} gladys
 * @param {ReturnType<import('./config.js').normalizeConfig>} config
 * @returns {{ connected: boolean, message: { en: string, fr: string } }}
 */
export function describeStatus(gladys, config) {
  const blueprints = buildBlueprints(gladys, config);
  const nothing = NOTHING_YET[getSuggestions().status];
  if (blueprints.length === 0) {
    return { connected: false, message: nothing ?? NOTHING_YET.disabled };
  }

  const devices = new Set((gladys.devices ?? []).map((device) => device.external_id));
  const isCreated = (blueprint) => devices.has(blueprint.deviceExternalId(gladys));
  const created = blueprints.filter(isCreated);
  const waiting = blueprints.filter((blueprint) => !isCreated(blueprint));

  // The network device needs no house: when it is all there is, the reason no
  // stop was found still has to reach the user.
  const houseHint =
    nothing && getSuggestions().status !== 'disabled' && !blueprints.some(({ stop }) => stop)
      ? { en: ` ${nothing.en}`, fr: ` ${nothing.fr}` }
      : { en: '', fr: '' };
  const credit = { en: ` ${NETWORK.attribution.en}`, fr: ` ${NETWORK.attribution.fr}` };

  // Devices whose source has not answered for a while (src/devices/outage.js):
  // said first, and "connected" only while another created device still reads.
  const outage = outageOf(created.map(({ key }) => key));
  if (outage.keys.length > 0) {
    const why = outage.userMessage ?? {
      en: 'The Szczecin open data is not answering right now.',
      fr: 'Les données ouvertes de Szczecin ne répondent pas pour l’instant.',
    };
    const all = outage.keys.length === created.length;
    return {
      connected: !all,
      message: {
        en: `${why.en} ${all ? 'Every device shows' : `${outage.keys.length} device(s) show`} “Unknown” or 999 until the next good read.${all ? '' : credit.en}`,
        fr: `${why.fr} ${all ? 'Tous les appareils affichent' : `${outage.keys.length} appareil(s) affiche(nt)`} « Inconnu » ou 999 jusqu’à la prochaine bonne lecture.${all ? '' : credit.fr}`,
      },
    };
  }

  // Added, and nothing read yet: "connected" is only said of a source that
  // answered.
  if (created.length > 0 && !anyReadOnce(created.map(({ key }) => key))) {
    return {
      connected: false,
      message: {
        en: `First reading of the Szczecin open data under way…${credit.en}`,
        fr: `Première lecture des données ouvertes de Szczecin en cours…${credit.fr}`,
      },
    };
  }

  if (waiting.length > 0) {
    const what = inventory(waiting);
    return {
      connected: true,
      message: {
        en: `Ready: ${what.en} to add. Open the “Discover” tab of this integration and press “Add”.${houseHint.en}${credit.en}`,
        fr: `Prêt : ${what.fr} à ajouter. Ouvrez l’onglet « Découverte » de cette intégration et cliquez sur « Ajouter ».${houseHint.fr}${credit.fr}`,
      },
    };
  }

  const what = inventory(blueprints);
  return {
    connected: true,
    message: {
      en: `Connected. Watching ${what.en}.${houseHint.en}${credit.en}`,
      fr: `Connecté. Surveille ${what.fr}.${houseHint.fr}${credit.fr}`,
    },
  };
}
