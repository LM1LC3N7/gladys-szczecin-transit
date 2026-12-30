// -----------------------------------------------------------------------------
// The GTFS-Realtime decoder: the service alerts.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALERT_EFFECT, decodeAlerts, GtfsRealtimeDecodeError } from '../src/api/gtfsRealtime.js';
import { encodeFeed } from './helpers/gtfsRealtimeEncoder.js';

const NOW = 1_760_100_000;

test('skips the fields it does not read and the deleted entities', () => {
  const alert = { effect: 1 };
  const { alerts } = decodeAlerts(
    encodeFeed({
      timestamp: 5,
      entities: [{ vehicle: { timestamp: 3 } }, { alert, isDeleted: true }, { alert }],
    }),
  );
  assert.equal(alerts.length, 1);
});

test('a truncated payload is reported as a malformed feed', () => {
  const feed = encodeFeed({ timestamp: 5, entities: [{ alert: { effect: 1 } }] });
  for (const length of [1, 3, feed.length - 1]) {
    assert.throws(() => decodeAlerts(feed.subarray(0, length)), GtfsRealtimeDecodeError);
  }
});

test('decodes the alerts: periods, entities, effect, severity and translated texts', () => {
  const feed = encodeFeed({
    timestamp: NOW,
    entities: [
      {
        id: 'a1',
        alert: {
          activePeriods: [{ start: NOW - 60, end: NOW + 3600 }, { start: NOW + 7200 }],
          informedEntities: [
            { agencyId: 'TL', routeId: '30053' },
            { routeType: 1, stopId: '8039' },
            { trip: { tripId: 'block_7_trip_3_service_3' } },
            { trip: {} },
          ],
          cause: 3,
          effect: 1,
          severity: 4,
          headerText: [
            { text: 'Expo Line disruption', language: 'en' },
            { text: 'Perturbation', language: 'fr' },
          ],
          descriptionText: [{ text: 'Shuttle buses' }],
        },
      },
      // A trip update in the same feed is skipped by the alerts decoder.
      { tripUpdate: { trip: { tripId: 'T1' }, stopTimeUpdates: [{ stopId: '1' }] } },
      { id: 'gone', isDeleted: true, alert: { effect: 1 } },
    ],
  });

  const decoded = decodeAlerts(feed);
  assert.equal(decoded.timestamp, NOW);
  assert.deepEqual(decoded.alerts, [
    {
      id: 'a1',
      activePeriods: [{ start: NOW - 60, end: NOW + 3600 }, { start: NOW + 7200 }],
      informedEntities: [
        { agencyId: 'TL', routeId: '30053' },
        { routeType: 1, stopId: '8039' },
        // A trip selector (M1): its trip_id, or "" when it names none.
        { tripId: 'block_7_trip_3_service_3' },
        { tripId: '' },
      ],
      cause: 3,
      effect: ALERT_EFFECT.NO_SERVICE,
      severity: 4,
      headerText: [
        { text: 'Expo Line disruption', language: 'en' },
        { text: 'Perturbation', language: 'fr' },
      ],
      descriptionText: [{ text: 'Shuttle buses', language: undefined }],
    },
  ]);
});

test('an empty alerts feed decodes to no alert', () => {
  assert.deepEqual(decodeAlerts(encodeFeed({ timestamp: NOW })), { timestamp: NOW, alerts: [] });
});
