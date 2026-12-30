# CLAUDE.md

Guidance for Claude Code (and any other contributor) working in this repository.

## What this project is

An **external Gladys Assistant integration** for the public transport of
Szczecin (Poland), buses and trams. It runs as a Docker container next to a
Gladys instance, talks to Gladys through the official SDK
(`@gladysassistant/integration-sdk`, v0.16), and publishes **read-only**
devices: one per watched stop, one for the network ("Szczecin – Network").

Unofficial: not affiliated with nor endorsed by ZDiTM. Open data under CC0 1.0,
no key. **No logo, and ZDiTM names nothing the integration shows** (store name,
device prefix, messages): it is only written in the attribution and the
trademark notice. `test/manifest.test.js` locks the manifest and
`src/network.js`.

**Design goal: usable by somebody who is not technical.** Nothing to type to
start: the house location (`location: true`) gives the suggested stops, and the
connection status line (`src/status.js`) says what to do next. Every new
setting needs a default that works, and every failure a message that says what
to do.

**Sister integrations.** `gladys-krakow-transit` (the base) and
`gladys-poznan-transit` share `src/api/http.js`, `src/configLoader.js`,
`src/devices/`, `src/scenes/` and `src/widgets/`. Own to this one:
`src/api/board.js` (a board per stop instead of network-wide feeds), the
`limitKey` of `request()`, the stop message, and a reading of the shape
`{ departures, message }`.

## Commands

```bash
npm ci
npm test               # node --test --test-timeout=60000, no network access
npm run lint           # eslint
npm run format         # prettier --write .
npm run format:check   # what CI checks
npm run update-stops   # regenerate gtfs/ from the API (two requests)
node scripts/mutants.mjs   # mutants of scripts/mutants.json: each must fail the suite
npx github:GladysAssistant/integration-store .   # store admission checks
```

Run `npm test`, `npm run lint` and `npm run format:check` before every commit:
CI (`.github/workflows/ci.yml`) runs the three. The CI minutes are counted:
batch the pushes (one push a day at most, unless asked otherwise).

## Layout

```
index.js                      builds the SDK object, starts src/app.js
src/app.js                    SDK wiring: handlers, lifecycle, status (tested on a fake Gladys)
src/network.js                the network: addresses, lines, names, attribution
src/config.js                 defaults, type coercion, watch-list mini-syntax, intervals
src/configLoader.js           getConfig() on `connected`, tried again until it answers
src/api/http.js               fetch with timeout, User-Agent, pauses (/data), bounded bodies
src/api/client.js             one GET of the open data; refusals as messages (ApiError)
src/api/board.js              the departures of a stop, its message, its description
src/api/stops.js              the stop table (gtfs/): search, nearby, tram or bus
src/api/lines.js              network status from the service alerts
src/api/gtfsRealtime.js       minimal GTFS-Realtime decoder (alerts)
src/api/text.js               operator texts as one bounded line of plain text
src/status.js                 the connection status line: what the user must do next
src/devices/index.js          device registry (typed + suggested + created) + manifest actions
src/devices/suggestions.js    the stops closest to the house
src/devices/stop.js           one device per watched stop
src/devices/lineStatus.js     the network status device
src/devices/pollSchedule.js   drops the poll ticks inside the configured interval
src/devices/stateCache.js     drops the states that did not move since the last read
src/devices/publish.js        publishes only to the features the created device has
src/devices/readings.js       last reading per device, shared with the widgets
src/devices/refreshLoop.js    the container's own ticker over the created devices
src/devices/outage.js         reads failing in a row: unknown states once, status line
src/scenes/triggers.js        scene events, computed between two polls of a device
src/scenes/actions.js         scene actions: a fresh read handed to the scene
src/widgets/index.js          dashboard widgets
scripts/update-stops.mjs      generates gtfs/ from the API
scripts/feed-age.mjs          measures the freshness of the data (one night, by hand)
gtfs/                         the stop table, shipped with the image
test/                         node:test suites; helpers: fake SDK, fetch stub, GTFS-RT encoder, fixtures
docs/en.md, docs/fr.md        user documentation (re-hosted by Gladys)
gladys-assistant-integration.json   the store manifest
```

Keep the separation: `index.js` holds no transit logic, `src/api/` only reads
the sources, `src/devices/` only turns a reading into features, `src/scenes/`
and `src/widgets/` only turn a blueprint's `read` into events, outputs and
cards.

## Data sources: what is known (read on 2026-12-30)

- **Documentation and terms**: https://www.zditm.szczecin.pl/en/zditm/for-developers
  (pages GTFS, API v2 departure boards, API v2 stops). CC0 1.0. 100 requests a
  minute per address, all endpoints together; name the application in the
  User-Agent; honour `Cache-Control`.
- **Board**: `/api/v2/departure-boards/{number}?limit={n}`, `max-age=10`.
  `limit` counts departures (10 are ten minutes at a busy stop), `limit=0` is
  the next 22 hours (624 departures, 1.7 s, 12 KB compressed at the busiest stop
  seen). The ETag changes at each read: no conditional request. Unknown stop:
  404 `Stop not found.`; unknown address: 404 `Endpoint not found.`
- **Identity of a departure**: `trip.gtfs_id` changes between two reads of the
  same run and repeats inside a board. `start_date` + `service` (duty of the
  vehicle) + line + scheduled time was unique on every board read.
- **Order**: a board is sorted by estimated time and the short one is the start
  of the one of 22 hours; `estimated` equals `scheduled` without tracking.
- **On demand**: `line.on_demand` is true for the 904 and 908, which only run when
  ordered by phone (17 departures at 82521, none tracked). Never a certain
  departure (`certain()` in `src/api/board.js`).
- **Two departures of one line at the same minute are real** (33 cases in the
  GTFS of a week, e.g. the 73 at 18:41): never merge by line and time. No night
  bus was listed on two service days from 29 December to 6 January.
- **`updated_at` is the time of the answer**: it does not prove that the
  vehicle positions are fresh (`scripts/feed-age.mjs` also reads the header of
  `gtfs-rt-trips.pb` for that).
- **Alerts**: `/storage/gtfs/gtfs-rt-alerts.pb`, rebuilt every minute; route_id
  is the line number; texts in pl, en, de, uk with HTML entities. One alert seen
  (effect STOP_MOVED).
- **Stops**: 1,555, of which 8 technical (left out). A few are never served.

## Conventions

- ES modules, Node >= 22, no runtime dependency besides the SDK. Do not add
  one without a strong reason.
- Prettier decides formatting; ESLint decides the rest.
- Comments explain **why**, in full sentences, in English.
- Every user-visible string in the manifest, actions and widgets is bilingual
  (`{ en, fr }`); text features follow the `language` setting.
- **External ids, feature keys, manifest keys are forever**: Gladys keys the
  devices, their history, the scenes and the dashboards on them. The line ids
  of `src/network.js` (`tram`, `bus`) are feature keys.
- **Features follow the core model.** Every feature has a numeric `min` and
  `max` (0/0 for text, `src/devices/featureRange.js`), `read_only` and
  `has_feedback`: Gladys answers HTTP 422 otherwise
  (`test/helpers/coreFeature.js` checks every device kind). Every device
  carries `poll_frequency` and `should_poll: true`: Gladys 5.3 polls them,
  and `src/devices/refreshLoop.js` covers the devices created before.
- **Created devices** are rebuilt from their params (`stop_code`, `routes`): never rename those params.
- **Versions belong to the Release workflow**: never edit `version` in
  `package.json` / the manifest, nor the `docker_image` tag, by hand.
- **Changelog**: every user-visible change adds a line under
  `## [Unreleased]` in `CHANGELOG.md`.
- **Never commit a personal stop**: use network landmarks in examples and tests
  (11511 Plac Rodła, 20111 Gumieńce, 10822 Brama Portowa, 40221 a night stop).
- Tests never touch the network: `test/helpers/stubFetch.js` routes `fetch`.
  They do read the real `gtfs/` table: a regeneration that drops a landmark
  shows there.
