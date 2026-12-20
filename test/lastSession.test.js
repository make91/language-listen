// The last started session, which the home screen offers to resume in one tap.
// What must hold: the field mappings come back as a Map with the model ids'
// own types (buildDeck looks them up with .get), and removing a deck forgets
// its session but not another deck's.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installEngine } from './fakeEngine.mjs';
import { saveLastSession, loadLastSession, clearLastSession } from '../src/session/lastSession.js';

const SETTINGS = { direction: 'target-to-native', order: 'sequential', targetLang: 'sv-SE', thinkingMs: 5000 };
const MAPPING = { front: 1, back: 0, audioOnly: [2], shown: [] };

beforeEach(() => installEngine());

test('nothing saved: nothing to resume', () => {
  assert.equal(loadLastSession(), null);
});

test('round trip keeps the settings and numeric model ids', () => {
  saveLastSession({ deckKey: 'abc', deckName: 'Swedish', cardCount: 10, overrides: new Map([[1342697561419, MAPPING]]), settings: SETTINGS });
  const last = loadLastSession();
  assert.equal(last.deckKey, 'abc');
  assert.deepEqual(last.settings, SETTINGS);
  assert.ok(last.overrides instanceof Map);
  assert.deepEqual(last.overrides.get(1342697561419), MAPPING);
});

test('a ready-made deck on the website keeps its address', () => {
  saveLastSession({ deckKey: 'abc', deckName: 'Japanese', cardCount: 10, overrides: new Map(), settings: SETTINGS, packUrl: 'https://example.com/packs/japanese-abc.apkg' });
  assert.equal(loadLastSession().packUrl, 'https://example.com/packs/japanese-abc.apkg');
});

test('a later start replaces the earlier one', () => {
  saveLastSession({ deckKey: 'abc', deckName: 'Swedish', cardCount: 10, overrides: new Map(), settings: SETTINGS });
  saveLastSession({ deckKey: 'def', deckName: 'Greek', cardCount: 5, overrides: new Map(), settings: { ...SETTINGS, targetLang: 'el-GR' } });
  assert.equal(loadLastSession().deckKey, 'def');
});

test('removing a deck forgets its session only', () => {
  saveLastSession({ deckKey: 'abc', deckName: 'Swedish', cardCount: 10, overrides: new Map(), settings: SETTINGS });
  clearLastSession('other');
  assert.equal(loadLastSession().deckKey, 'abc');
  clearLastSession('abc');
  assert.equal(loadLastSession(), null);
});

test('no deck key (a deck opened without a hash): not saved', () => {
  saveLastSession({ deckKey: undefined, deckName: 'x', cardCount: 1, overrides: new Map(), settings: SETTINGS });
  assert.equal(loadLastSession(), null);
});

test('a damaged record is ignored', () => {
  localStorage.setItem('language-listen:last-session', '{"deckKey":"abc"}');
  assert.equal(loadLastSession(), null);
  localStorage.setItem('language-listen:last-session', 'not json');
  assert.equal(loadLastSession(), null);
});
