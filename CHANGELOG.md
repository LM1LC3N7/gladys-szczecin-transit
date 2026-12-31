# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-31

### Security

- `ws` 8.23.4 in the lock (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525; dependency of the
  integration SDK).

### Fixed

- A short failure of the network no longer empties the devices, nor makes the scenes forget a bus
  on its approach. The devices show 999 or "Unknown" after about 3 minutes, three failed reads in
  a row at least; it was after three failed reads, one minute when the refresh interval is 30
  seconds. "Departure approaching" forgets the thresholds crossed meanwhile only after 5 minutes
  without a good read.
- "Network status changed" starts, once, for trams or buses disrupted or back to normal while the
  open data was not answering, or while the alerts were too old, at the first good read. Such an
  event was lost after three failed reads, or as soon as the alerts were too old.
- Values Gladys refuses (it is restarting) are no longer taken for a failure of the network.

## [0.1.1] - 2026-12-31

### Added

- Next bus and tram departures of every Szczecin stop in real time, without any
  key or account, with the message of the stop.
- Status of the trams and of the buses, from the open service alerts.
- The closest stops suggested from the house location; stop search by name
  (Polish letters optional) or number.
- Lines that come rarely: the departures of the next 22 hours are read when the
  board of a busy stop is too short to show them.
- Trips on demand (lines 904 and 908) shown with their mention; they never count
  as a certain departure and start no scene.
- Dashboard widgets, scene triggers and scene actions. "Departure approaching"
  waits for a vehicle tracked live, unless the scene also asks for the scheduled
  departures, and fires once per trip and mark. When the tracking stops on the
  approach, the scheduled time takes over for the scenes that ask for it, if the
  vehicle was on time. A vehicle that has already left starts nothing. An event
  Gladys refuses is sent once more, at the next read.

[Unreleased]: https://github.com/LM1LC3N7/gladys-szczecin-transit/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-szczecin-transit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-szczecin-transit/releases/tag/v0.1.1
