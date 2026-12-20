// Tuning's shown lines: which of a deck's fields it offers, and the layout a
// new choice gives. The Swedish pack's fields: Sentence, English, New words,
// Language Code (the same on every card, so not offered).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installEngine, freshImport } from './fakeEngine.mjs';

const MODULE = new URL('../src/ui/shownLines.js', import.meta.url).href;

const model = {
  id: 7,
  fieldNames: ['Sentence', 'English', 'New words', 'Language Code'],
  fieldHasAudio: [false, false, false, false],
  guessFront: 0,
  guessBack: 1,
  guessAudioOnly: [],
  guessReading: -1,
};
const inspection = {
  deckHash: 'h',
  models: [model],
  notesByModel: new Map([[7, [{ fields: ['Och?', 'So?', 'och', 'sv'] }, { fields: ['Var?', 'Where?', 'var', 'sv'] }]]]),
};

test('New words is offered, off at first; Language Code is not', async () => {
  installEngine();
  const { shownLineChoices } = await freshImport(MODULE);
  assert.deepEqual(shownLineChoices(inspection, new Map()), { fields: [{ name: 'New words', on: false }] });
});

test('switching New words on shows that field and keeps the rest of the layout', async () => {
  installEngine();
  const { shownLineChoices, withShownLines } = await freshImport(MODULE);
  const overrides = withShownLines(inspection, new Map(), ['New words']);
  assert.deepEqual(overrides.get(7), { front: 0, back: 1, audioOnly: [], shown: [2] });
  assert.deepEqual(shownLineChoices(inspection, overrides), { fields: [{ name: 'New words', on: true }] });
  assert.deepEqual(withShownLines(inspection, overrides, []).get(7).shown, []);
});
