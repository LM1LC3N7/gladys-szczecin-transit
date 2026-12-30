// -----------------------------------------------------------------------------
// The open data of the network: one GET, its refusals turned into a message
// the user can act on (`ApiError`), its answer as JSON or as bytes.
//
// The pauses of a failing source are kept by src/api/http.js.
// -----------------------------------------------------------------------------

import {
  MAX_ERROR_BODY_BYTES,
  readBody,
  readBodyText,
  request,
  sourceKey,
  SourcePausedError,
} from './http.js';
import { NETWORK } from '../network.js';

/**
 * Error of the open data, with the explanation the user can act on:
 * `userMessage` says it now, `lastingMessage` without what changes by the
 * minute ("next try in 2 min"), for what stays on screen (the status line).
 */
export class ApiError extends Error {
  /**
   * @param {string} message technical message, for the logs
   * @param {{ status?: number, userMessage?: { en: string, fr: string },
   *   lastingMessage?: { en: string, fr: string } }} [details]
   */
  constructor(message, { status, userMessage, lastingMessage = userMessage } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.userMessage = userMessage;
    this.lastingMessage = lastingMessage;
  }
}

/** An answer that is not what was asked for (a web page, an empty or cut file). */
export const UNREADABLE_MESSAGE = {
  en: 'The Szczecin open data answered something unreadable (a web page, an empty or cut file): the next refresh will try again.',
  fr: 'Les données ouvertes de Szczecin ont répondu quelque chose d’illisible (une page web, un fichier vide ou coupé) : le prochain rafraîchissement réessaiera.',
};

const RATE_LIMITED_MESSAGE = {
  en: 'The Szczecin open data limits the number of requests: the next refresh will try again.',
  fr: 'Les données ouvertes de Szczecin limitent le nombre de requêtes : le prochain rafraîchissement réessaiera.',
};

/** An address the server no longer serves (HTTP 404 or 410). */
export function goneMessage(status) {
  return {
    en: `This part of the Szczecin open data is not published any more (HTTP ${status}): no value is shown until it comes back.`,
    fr: `Cette partie des données ouvertes de Szczecin n’est plus publiée (HTTP ${status}) : aucune valeur n’est affichée jusqu’à son retour.`,
  };
}

/** A stop number the operator does not know. */
export const UNKNOWN_STOP_MESSAGE = (code) => ({
  en: `Stop ${code} does not exist: check the 5-digit number with the “Find a stop” button.`,
  fr: `L’arrêt ${code} n’existe pas : vérifiez le numéro à 5 chiffres avec le bouton « Chercher un arrêt ».`,
});

/**
 * Why an address is paused, when its refusal said something precise: repeated
 * while it is not asked again.
 * @type {Map<string, { en: string, fr: string }>}
 */
const refusals = new Map();

/** Forget the refusals remembered (configuration change, tests). */
export function clearRefusals() {
  refusals.clear();
}

/** The messages of a paused source: now, and as long as it lasts. */
function pausedMessages(key, retryInMs) {
  const minutes = Math.max(1, Math.ceil(retryInMs / 60_000));
  const why = refusals.get(key) ?? {
    en: 'The Szczecin open data did not answer well lately.',
    fr: 'Les données ouvertes de Szczecin ont mal répondu ces derniers temps.',
  };
  return {
    userMessage: {
      en: `${why.en} Next try in ${minutes} min.`,
      fr: `${why.fr} Prochain essai dans ${minutes} min.`,
    },
    lastingMessage: {
      en: `${why.en} The integration tries again by itself.`,
      fr: `${why.fr} L’intégration réessaie toute seule.`,
    },
  };
}

/**
 * GET one address.
 * @param {string} url
 * @param {{ label: string, accept: string, limitKey?: string, pauseKey?: string,
 *   refusal?: (status: number, body: string) => { en: string, fr: string } | null }} options
 *   `label` names it in the logs; `refusal` reads a 404 or a 410
 * @returns {Promise<Response>} an OK response
 */
async function get(url, { label, accept, limitKey, pauseKey, refusal }) {
  const key = sourceKey(url);
  let response;
  try {
    // An address taken off the server is asked again ever later, not once per
    // refresh without end.
    response = await request(url, {
      headers: { Accept: accept },
      pauseGone: true,
      limitKey,
      pauseKey,
    });
  } catch (err) {
    if (err instanceof SourcePausedError) {
      throw new ApiError(`${label}: ${err.message}`, {
        status: err.status,
        ...pausedMessages(err.source, err.retryInMs),
      });
    }
    throw new ApiError(`${label} unreachable: ${err.message}`);
  }
  if (response.ok) {
    refusals.delete(key);
    return response;
  }
  const { status } = response;
  const body = await readBodyText(response, MAX_ERROR_BODY_BYTES).catch(() => '');
  if (status === 429) {
    throw new ApiError(`${label} answered HTTP 429 (rate limited)`, {
      status,
      userMessage: RATE_LIMITED_MESSAGE,
    });
  }
  if (status === 404 || status === 410) {
    const userMessage = refusal?.(status, body) ?? goneMessage(status);
    refusals.set(key, userMessage);
    throw new ApiError(`${label} answered HTTP ${status}`, { status, userMessage });
  }
  throw new ApiError(`${label} answered HTTP ${status}`, { status });
}

/**
 * GET an endpoint of the API, as JSON. The documentation promises a `data`
 * member: without it the answer is not one of the API.
 * @param {string} url
 * @param {{ label: string, maxBytes?: number, pauseKey?: string,
 *   refusal?: (status: number, body: string) => { en: string, fr: string } | null }} options
 * @returns {Promise<unknown>} the `data` of the answer
 */
export async function readApi(url, { label, maxBytes, pauseKey, refusal }) {
  const response = await get(url, {
    label,
    accept: 'application/json',
    limitKey: NETWORK.api.limitKey,
    pauseKey,
    refusal,
  });
  let text;
  try {
    text = await readBodyText(response, maxBytes);
  } catch (err) {
    throw new ApiError(`${label}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(text)?.data;
  } catch {
    // Said below, without quoting the body.
  }
  if (data === undefined || data === null) {
    throw new ApiError(`${label}: not a JSON answer of the API`, {
      userMessage: UNREADABLE_MESSAGE,
    });
  }
  return data;
}

/**
 * GET a GTFS-Realtime feed, as bytes.
 * @param {string} url
 * @param {{ label: string }} options
 * @returns {Promise<Uint8Array>}
 */
export async function readFeed(url, { label }) {
  const response = await get(url, {
    label,
    accept: 'application/x-protobuf, application/octet-stream;q=0.9, */*;q=0.8',
  });
  try {
    return await readBody(response);
  } catch (err) {
    throw new ApiError(`${label}: ${err.message}`);
  }
}
