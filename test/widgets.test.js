// -----------------------------------------------------------------------------
// Dashboard widgets: every content must pass the SDK's own validator (the
// vocabulary and the budget the core enforces), and no failure may reach the
// dashboard as an exception.
// -----------------------------------------------------------------------------

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { createFakeGladys } from './helpers/fakeGladys.js';
import { restoreFetch, stubFetch } from './helpers/stubFetch.js';
import {
  ALERTS,
  alertsFeed,
  board,
  boardAnswer,
  forgetAll,
  lineAlert,
  UNKNOWN_STOP,
} from './helpers/fixtures.js';
import { normalizeConfig } from '../src/config.js';
import { departuresContent, truncate, WIDGETS } from '../src/widgets/index.js';

const config = normalizeConfig({ stops: '11511', language: 'fr' });
const settings = { stop: 'transit-stop:11511' };
const ofType = (content, type) => content.components.filter((one) => one.type === type);
const texts = (content) => ofType(content, 'text').map((one) => one.text);

/** Ask a widget, and check its content as the SDK does. */
async function show(key, request, options) {
  const content = await WIDGETS[key](createFakeGladys(), { config, ...request }, options);
  assert.deepEqual(validateWidgetContent(content), []);
  return content;
}

beforeEach(() => forgetAll());
afterEach(() => restoreFetch());

test('the departures: capped, late in orange, scheduled in grey, the message below', async () => {
  const departures = Array.from({ length: 12 }, (_, index) => ({
    minutes: 1.1 + index * 4,
    delay: index === 3 ? 600 : index === 5 ? null : 0,
  }));
  stubFetch({
    [board('11511')]: boardAnswer(Date.now(), departures, { messages: ['Objazd linii 75.'] }),
  });
  const content = await show('departures', { settings });
  const [{ items }] = ofType(content, 'status');
  assert.equal(items.length, 8);
  assert.equal(items.filter((item) => item.color === 'warning').length, 1);
  const scheduled = items.filter((item) => item.color === 'neutral');
  assert.equal(scheduled.length, 1);
  assert.match(scheduled[0].value, /^~\d+ min$/);
  assert.equal(texts(content).at(-1), 'Objazd linii 75.');
  // Without a message, the legend of the "~".
  forgetAll();
  stubFetch({ [board('11511')]: boardAnswer(Date.now(), departures) });
  assert.equal(texts(await show('departures', { settings })).at(-1).fr, '~ horaire prévu.');
});

test('a trip on demand: a row that says so, never the next departure', async () => {
  const onDemand = { minutes: 2.5, line: '904', delay: null, onDemand: true };
  stubFetch({ [board('11511')]: boardAnswer(Date.now(), [onDemand, { minutes: 9.5 }]) });
  const content = await show('departures', { settings });
  assert.equal(ofType(content, 'value')[0].value, 9);
  const [{ items }] = ofType(content, 'status');
  assert.deepEqual(items[0].value, {
    en: '~2 min, on demand, to book',
    fr: '~2 min, à la demande, à réserver',
  });
  assert.equal(items[1].value, '9 min');
  // Alone, however far or close, tracked or not: no tile, still a valid card.
  for (const [minutes, realtime, fr, color] of [
    [1319, false, '~1319 min, à la demande, à réserver', 'neutral'],
    [0, false, '~ À l’arrêt, à la demande, à réserver', 'neutral'],
    [0, true, 'À l’arrêt, à la demande, à réserver', 'neutral'],
  ]) {
    const departure = { route: '904', headsign: '', minutes, realtime, onDemand: true };
    const alone = departuresContent('Arrêt', { departures: [departure], message: '' });
    assert.deepEqual(validateWidgetContent(alone), []);
    assert.equal(ofType(alone, 'value').length, 0);
    const [row] = ofType(alone, 'status')[0].items;
    assert.deepEqual([row.value.fr, row.color], [fr, color]);
  }
});

test('an empty board says so, with the message that may explain it', () => {
  const content = departuresContent('Arrêt', { departures: [], message: 'Nieczynny.' });
  assert.deepEqual(validateWidgetContent(content), []);
  assert.equal(content.components[1].text.fr, 'Aucun passage à venir. Nieczynny.');
  const long = departuresContent('Arrêt', { departures: [], message: 'słowo '.repeat(80) });
  assert.deepEqual(validateWidgetContent(long), []);
});

test('the network: a row per kind, the message of what is not normal', async () => {
  stubFetch({ [ALERTS]: alertsFeed([lineAlert('tram')]) });
  const content = await show('line_status', {});
  const items = ofType(content, 'status').flatMap((one) => one.items);
  assert.deepEqual(
    items.map((item) => item.color),
    ['danger', 'success'],
  );
  assert.equal(texts(content).at(-1).fr, 'Tramways : 3: Tramwaje nie kursują.');
  // Both disrupted, with long messages: still one text, both told.
  forgetAll();
  const long = 'Remont. '.repeat(60);
  stubFetch({ [ALERTS]: alertsFeed([lineAlert('tram', long), lineAlert('bus', long)]) });
  assert.match(texts(await show('line_status', {})).at(-1).en, /^Trams: 3: .*… · Buses: 75: .*…$/);
});

test('failures become a card that says what is wrong', async () => {
  const problem = async (request, key = 'departures') => {
    const content = await show(key, request);
    return texts(content)[0].fr;
  };
  stubFetch({ [board('11511')]: UNKNOWN_STOP });
  assert.match(await problem({ settings }), /L’arrêt 11511 n’existe pas/);
  forgetAll();
  stubFetch({ [board('11511')]: { status: 403, body: '' } });
  assert.match(await problem({ settings }), /ne peuvent? pas être lus|pas pu être lu/);
  assert.match(await problem({ settings: {} }), /Choisissez un arrêt/);
  const off = normalizeConfig({ watch_lines: false });
  assert.match(await problem({ config: off }, 'line_status'), /n’est pas surveillé/);
});

test('a slow API gets a loading card rather than a dashboard error', async () => {
  // An answer that comes, but long after the card's deadline.
  globalThis.fetch = () =>
    new Promise((resolve) => setTimeout(() => resolve(new Response('', { status: 503 })), 100));
  const content = await show('departures', { settings }, { deadlineMs: 10 });
  assert.match(content.components[0].text.en, /longer than usual/);
});

test('truncate', () => {
  assert.equal(truncate('abc', 5), 'abc');
  assert.equal(truncate('abcdef', 5), 'abcd…');
});
