# Szczecin Transit for Gladys

External integration for [Gladys Assistant](https://gladysassistant.com) that
brings the public transport of Szczecin (Poland) into your smart home, from the
open data of the city:

- **next bus and tram departures in real time** for every stop;
- **status of the trams and of the buses**, from the open service alerts.

**Nothing to configure, no key, no account:** the integration reads the
location of the house from Gladys and offers the closest stops in the Discover
tab.

**Unofficial**: not affiliated with, nor endorsed by, Zarząd Dróg i Transportu
Miejskiego w Szczecinie (ZDiTM), the City of Szczecin or the operators. No logo
is used, and these names only name the source of the data.

User documentation: [français](docs/fr.md) · [English](docs/en.md).

## What you get in Gladys

| Kind                  | Content                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| Devices               | one per stop (minutes to wait, line, summary, message), one for the network                             |
| Dashboard widgets     | departures board, network status                                                                        |
| Scene triggers        | departure approaching (1–15 min, tracked live by default), trams or buses disrupted / restored / notice |
| Scene actions         | read the next departures of a stop, read the status of the trams or the buses                           |
| Configuration buttons | find a stop by name                                                                                     |

Requires Gladys **5.3.0** or later.

## How it works

- **Departures**: the board of each stop, from the open API of the city
  (version 2), with the scheduled and the estimated time of each departure. No
  timetable is read. A full board that lacks the wanted line is completed by the
  board of the next 22 hours, kept 15 minutes, 2 when the first one contradicts
  it.
- **Trips on demand** (lines 904 and 908) are shown as such, never counted as a
  certain departure, and start no scene.
- **Network status**: the GTFS-Realtime service alerts feed, sorted by the kind
  (tram, bus) of the lines each alert names. An alert about stops, single trips
  (with or without their line) or trains only is a notice.
- **The stop table** (`gtfs/stops.json`, `gtfs/routes.json`) is generated from
  the same API by `npm run update-stops` and ships with the image: the search
  and the suggestions need no request to find a stop.
- **Politeness**: a User-Agent naming the integration, at most 50 board reads a
  minute for the refresh (the API allows 100 requests), bodies bounded, and a
  pause after a 429 (the whole API), a 5xx, a 404/410 or no answer (that address
  only; the board of 22 hours apart from the short one): 1 minute doubling up to 6 hours, `Retry-After` kept, saved in
  `/data/pauses.json`.

## Development

```bash
npm install
npm test               # node --test, no network access
npm run lint           # ESLint
npm run format:check   # Prettier, as the CI runs it
npm run update-stops   # regenerate gtfs/ from the API (two requests)
node scripts/mutants.mjs   # the mutants of scripts/mutants.json, each must fail a test
npx github:GladysAssistant/integration-store .   # store admission checks
```

The project follows the official
[integration template](https://github.com/GladysAssistant/integration-template-js):
Node 22+, ES modules, the Gladys SDK as the only runtime dependency, a Docker
image published to GHCR by the Release workflow. It shares its code with
[gladys-krakow-transit](https://github.com/LM1LC3N7/gladys-krakow-transit) and
the other networks of the family. See [CLAUDE.md](CLAUDE.md) for the
architecture and the conventions.

## Data and licences

- Source: ZDiTM Szczecin (CC0 1.0), published on
  https://www.zditm.szczecin.pl/en/zditm/for-developers under
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Provided
  without warranty; no endorsement implied.
- ZDiTM and its logo are or may be names and trademarks of their owners.
- Code: Apache License 2.0. Parts of `src/devices/` are adapted from
  [prohand/gladys-transport-commun-lyonnais](https://github.com/prohand/gladys-transport-commun-lyonnais)
  (Apache-2.0), see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
