// -----------------------------------------------------------------------------
// The transit network this integration serves: the public transport of
// Szczecin (Poland), the buses and the trams, as published in open data by the
// city's roads and public transport authority (www.zditm.szczecin.pl, "For
// developers"), under CC0 1.0, without key nor account.
//
// Everything that names the network or its addresses lives here, so the rest
// of the code reads "the network", "the board", "the lines". The sister
// integrations (Kraków, Poznań, Adelaide...) read network-wide GTFS-Realtime
// feeds; Szczecin publishes the board of each stop (its API, version 2) with
// the scheduled and the estimated time of every departure, so no timetable is
// read here. Only the service alerts are GTFS-Realtime.
//
// The brand of the authority is never a name the integration shows (store
// name, device prefix, messages); it is only written in the attribution and in
// the trademark notice of the docs.
// -----------------------------------------------------------------------------

const SITE = 'https://www.zditm.szczecin.pl';
const API = `${SITE}/api/v2`;

export const NETWORK = {
  /** The device names start with it: "Szczecin – Plac Rodła 11511". */
  stopPrefix: 'Szczecin – ',
  /** The language of the texts when the user did not choose one. */
  defaultLanguage: 'en',

  /** The page of the open data: its documentation and its terms. */
  portal: `${SITE}/en/zditm/for-developers`,
  /** The licence of the data; written into gtfs/*.json. */
  termsUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',

  api: {
    /**
     * What a "too many requests" pauses: 100 requests a minute per address,
     * all the endpoints of the API together.
     */
    limitKey: API,
    stopsUrl: `${API}/stops`,
    linesUrl: `${API}/lines`,
    /**
     * The board of a stop: its next `limit` departures, or all those of the
     * next 22 hours with 0.
     * @param {string} code the stop number
     * @param {number} limit
     */
    boardUrl: (code, limit) => `${API}/departure-boards/${encodeURIComponent(code)}?limit=${limit}`,
  },

  alerts: {
    url: `${SITE}/storage/gtfs/gtfs-rt-alerts.pb`,
    /** Rebuilt every minute: never read faster. */
    rebuildMs: 60_000,
    /** A header older than this says nothing about now. */
    staleSeconds: 15 * 60,
  },

  /**
   * The "lines" of the network device: the trams and the buses, each with the
   * alerts of its lines (their kind is in gtfs/routes.json). One feature per
   * line of the city would be a hundred. The `id` keys are forever: Gladys
   * keys the features, the history and the scenes on them.
   */
  lines: [
    { id: 'tram', name: { en: 'Trams', fr: 'Tramways' } },
    { id: 'bus', name: { en: 'Buses', fr: 'Bus' } },
  ],
  /** "Network" in the device and widget names. */
  linesName: { en: 'Network', fr: 'Réseau' },

  /** The source, which the open data page likes to see named (no obligation). */
  attribution: {
    en: 'Source: ZDiTM Szczecin (CC0 1.0).',
    fr: 'Source : ZDiTM Szczecin (CC0 1.0).',
  },

  /** The search example of the "Find a stop" answers: a network landmark. */
  examples: { search: 'Plac Rodła' },
};
