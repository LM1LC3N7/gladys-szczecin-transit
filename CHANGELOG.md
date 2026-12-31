# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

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

[Unreleased]: https://github.com/LM1LC3N7/gladys-szczecin-transit/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-szczecin-transit/releases/tag/v0.1.1
