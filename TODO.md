# TODO

## Decisions

- **Version 0.1.0** set by hand in package.json, the lock, the manifest and
  `docker_image` (first release; the Release workflow takes over after). SDK
  `^0.16.1`.
- **Terms re-read 2026-12-30** on the developer pages (GTFS, departure boards,
  stops; no PDF there): CC0 1.0, any use, no notification, no contact, no
  indemnity clause; citing the source is appreciated. 100 requests a minute per
  address, a User-Agent naming the application.
- **Departures from the API v2 boards**, not from GTFS-Realtime: the boards give
  absolute scheduled and estimated times, so there is no timetable to download
  (5 MB), no stop sequence and no time zone to compute.
- **Lessons of Poznań, checked here**: no night bus written on two days (0 in
  the GTFS of 29 December to 6 January), but real doubles on the same minute:
  only an identical departure is dropped. No stop sequence is used. A big delay
  one hour ahead at a terminus was a plausible late vehicle: delays are believed
  from 15 minutes early to 2 hours late, else the scheduled time is shown.
- **`gtfs_id` is not an identity** (see CLAUDE.md): duty + line + scheduled
  time.
- **Full boards**: a line filter reads 50 departures; when that is not enough,
  the 22 hours are read and kept 15 minutes. A departure they put before the
  end of the short board, which does not list it, is late or withdrawn: read
  again (every 2 minutes at most), else kept as scheduled, never "no departure".
  The heavy board has its own pause.
- **Trips on demand** (`line.on_demand`, never tracked on 2026-12-30): in the
  summary and the widget with "on demand, to book"; not in the countdowns, the
  minutes nor the count of the scene action; no scene event, even if tracked.
- **Scenes**: `tracking` select (`live` by default, `all`), required, because the
  core refuses a checkbox in a trigger and an empty filter matches everything.
  One event per mark, run and value of `tracking`, kept in memory only: a
  restart forgets it.
- **Tracking lost on the approach** (rule of the lot): with `all`, the marks left
  still fire on the scheduled time, unless the vehicle was more than 2 minutes
  late or early when last tracked (`TRUSTED_DELAY_SECONDS`). Measured on
  2026-12-30: tracking lost by 4 runs of 50 (18 min), then 11 of 82 (40 min, 5
  stops), each with a delay of 0 s; the 5 tracked again were 20 to 142 s late.
- **An event that fails** (rule of the lot): refused by Gladys (`GladysApiError`)
  or never sent (no connection: the `cause` of "fetch failed"), it is tried once
  more, at the next read, if it is still the lowest mark of a vehicle that has not
  left. An answer that is lost (`TimeoutError` of the SDK after 15 s, connection
  cut) counts as sent: the scene may have run.
- **Status line**: no delay to the next try (it is sent once and stays), not
  "connected" before the first good read.
- **A bus that has left starts nothing** (review r3): neither the marks it jumped
  over between two reads, nor a second try.
- **One failure for the requests sent together** (review r3): a failure counts only
  when its request was sent after the last one counted, never shortens a pause,
  and a good answer lifts a pause only when its request was sent after it. Sent
  before, it leaves the pause and puts the count back to one: a board always
  refused before the others are served paused them for hours. The two
  boards of a stop shown with and without a line filter, cut together, doubled its
  pause twice each time.
- **Shared limit**: a 429 pauses the whole API; the refresh stays at 50 boards a
  minute, the interval getting longer above 25 stops at 30 s.
- **An alert that names no known line** counts for the trams and the buses; one
  that is only about stops or trips (with or without their line) or trains
  is a notice. No SKM line is in the API today: `S` + digits is read as a train.
- **Told in the docs, not solved**: withdrawn trips absent from the alerts, the
  note of a trip (`trip.note`), the lines 58 and 59 missing at 11511.
- **No logo**: the logo of the authority holds the griffin of the city's arms,
  CC0 waives no trademark right, and no press or brand page was found. The cover
  is the generated card of the sister integrations.
- **No `keywords`**; `countries: ["PL"]` with `gladys_version: ">=5.3.0"`.
- **Workflows**: the template's `.github/`, nothing changed by hand.

## Open questions for Louis

- None.

## Next

- **`gi install` not done** (asked by the lot, dev sandbox short of memory):
  install in a real Gladys and look at the devices, the widgets and the scenes
  before the release.
- **Measure one night** before the release:
  `node scripts/feed-age.mjs 330 120 40221 > feed-age.csv`, from 23:30 local
  time. Not run: only its one-minute form was, in the afternoon.
- **Compare a board with a sign** of the city or the operator's page.
- **Alerts**: one single alert was seen; how a real disruption is worded and
  classified is not known.
- **Stop messages**: none was seen on the boards read; the documentation gives
  them as a list of texts.
- `gtfs/` is regenerated by hand (`npm run update-stops`) before a release.

## Outage after 3 minutes (2026-12-31)

- A failure of about 5 minutes can last 7 for the integration: after an error of the server the
  pauses of `src/api/http.js` are 1, 2, then 4 minutes. The thresholds crossed meanwhile are then
  lost, as before.

## Next patch

Next patch: say in the docs (EN, FR) that after an outage a threshold may start late, and advise {{minutes}} in the message
