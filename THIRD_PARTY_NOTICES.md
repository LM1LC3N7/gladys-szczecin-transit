# Third-party notices

Szczecin Transit for Gladys (gladys-szczecin-transit)
Copyright 2026 the gladys-szczecin-transit contributors, Apache License 2.0
(see LICENSE).

## Code

This product includes software adapted from:

- gladys-transport-commun-lyonnais
  (https://github.com/prohand/gladys-transport-commun-lyonnais), licensed
  under the Apache License 2.0: src/devices/pollSchedule.js, stateCache.js,
  readings.js, featureRange.js, publish.js, refreshLoop.js, and the
  structure of index.js, src/devices/index.js, src/scenes/ and src/widgets/.
- integration-template-js
  (https://github.com/GladysAssistant/integration-template-js), licensed
  under the Apache License 2.0: the GitHub workflows, the release script, the
  Dockerfile and the lint configuration.
- gladys-krakow-transit (https://github.com/LM1LC3N7/gladys-krakow-transit),
  gladys-poznan-transit and their sister integrations, licensed under the
  Apache License 2.0: the rest of the shared code.

The only runtime dependency, @gladysassistant/integration-sdk, is licensed
under the Apache License 2.0.

## Data

This product includes data derived from the open data of the public transport
of Szczecin (gtfs/stops.json, gtfs/routes.json).

Source: ZDiTM Szczecin (CC0 1.0), Zarząd Dróg i Transportu Miejskiego w
Szczecinie, published on https://www.zditm.szczecin.pl/en/zditm/for-developers.

Licence: CC0 1.0 Universal (public domain dedication),
https://creativecommons.org/publicdomain/zero/1.0/

The stop table keeps the number, the name and the position of each stop where
passengers board, and the kind (tram, bus) of each line. The data are provided
without warranty. Their use here does not imply that the authority, the City of
Szczecin or the operators participate in, approve or endorse this software.

Read at run time (not distributed with this software): the departure boards of
the API, version 2, and the GTFS-Realtime service alerts, under the same
licence.

## Trademarks

ZDiTM (Zarząd Dróg i Transportu Miejskiego w Szczecinie) and its logo are or may
be names and trademarks of their owners; CC0 waives no trademark right. This
integration is unofficial, not affiliated with nor endorsed by them. No logo is
used, and these names name nothing the integration shows.
