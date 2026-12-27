// Each deck's last started session, which the home screen offers to resume in
// one tap. What must hold: the field mappings come back as a Map with the
// model ids' own types (buildDeck looks them up with .get); every deck keeps
// its own settings, the most recent first; removing or updating a deck
// touches its session only; and the one session saved before sessions were
// kept per deck is carried over.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installEngine } from './fakeEngine.mjs';
import {
  saveDeckSession,
  loadDeckSession,
  loadDeckSessions,
  clearDeckSession,
  moveDeckSession,
} from '../src/session/deckSessions.js';
import { saveResumeCardIndex, loadResumeCardIndex, clearDeckPositions } from '../src/session/progress.js';

const SETTINGS = { direction: 'target-to-native', order: 'sequential', targetLang: 'sv-SE', thinkingMs: 5000 };
const MAPPING = { front: 1, back: 0, audioOnly: [2], shown: [] };
const session = (deckKey, over = {}) => ({ deckKey, deckName: deckKey, cardCount: 10, overrides: new Map(), settings: SETTINGS, ...over });
const keys = () => loadDeckSessions().map((s) => s.deckKey);

beforeEach(() => installEngine());

test('nothing saved: nothing to resume', () => {
  assert.equal(loadDeckSession('abc'), null);
  assert.deepEqual(loadDeckSessions(), []);
});

test('round trip keeps the settings and numeric model ids', () => {
  saveDeckSession(session('abc', { overrides: new Map([[1342697561419, MAPPING]]) }));
  const s = loadDeckSession('abc');
  assert.deepEqual(s.settings, SETTINGS);
  assert.ok(s.overrides instanceof Map);
  assert.deepEqual(s.overrides.get(1342697561419), MAPPING);
});

test('a ready-made deck on the website keeps its address', () => {
  saveDeckSession(session('abc', { packUrl: 'https://example.com/packs/japanese-abc.apkg' }));
  assert.equal(loadDeckSession('abc').packUrl, 'https://example.com/packs/japanese-abc.apkg');
});

test('each deck keeps its own settings, most recent first', async () => {
  saveDeckSession(session('sv'));
  await new Promise((r) => setTimeout(r, 5));
  saveDeckSession(session('ja', { settings: { ...SETTINGS, targetLang: 'ja-JP' } }));
  assert.deepEqual(keys(), ['ja', 'sv']);
  assert.equal(loadDeckSession('sv').settings.targetLang, 'sv-SE');
  assert.equal(loadDeckSession('ja').settings.targetLang, 'ja-JP');
  await new Promise((r) => setTimeout(r, 5));
  saveDeckSession(session('sv', { settings: { ...SETTINGS, direction: 'target-only' } }));
  assert.deepEqual(keys(), ['sv', 'ja']);
  assert.equal(loadDeckSession('sv').settings.direction, 'target-only');
});

test('removing a deck forgets its session only', () => {
  saveDeckSession(session('abc'));
  saveDeckSession(session('def'));
  clearDeckSession('other');
  clearDeckSession('abc');
  assert.deepEqual(keys(), ['def']);
});

test('an updated deck keeps its session under the new copy', () => {
  saveDeckSession(session('old', { overrides: new Map([[7, MAPPING]]) }));
  moveDeckSession('old', 'new');
  assert.equal(loadDeckSession('old'), null);
  assert.equal(loadDeckSession('new').deckKey, 'new');
  assert.deepEqual(loadDeckSession('new').overrides.get(7), MAPPING);
});

test('no deck key (a deck opened without a hash): not saved', () => {
  saveDeckSession(session(undefined));
  assert.deepEqual(loadDeckSessions(), []);
});

test('the single session saved before per-deck sessions is carried over', () => {
  localStorage.setItem(
    'language-listen:last-session',
    JSON.stringify({ deckKey: 'abc', deckName: 'Japanese', cardCount: 10, overrides: [[7, MAPPING]], settings: SETTINGS, savedAt: 1 })
  );
  assert.deepEqual(loadDeckSession('abc').overrides.get(7), MAPPING);
  assert.equal(localStorage.getItem('language-listen:last-session'), null);
});

test('a damaged record is ignored', () => {
  localStorage.setItem('language-listen:deck-sessions', JSON.stringify({ abc: { deckKey: 'abc' } }));
  assert.equal(loadDeckSession('abc'), null);
  assert.deepEqual(loadDeckSessions(), []);
  localStorage.setItem('language-listen:deck-sessions', 'not json');
  assert.deepEqual(loadDeckSessions(), []);
});

test('removing a deck forgets every place kept for it, in order and each shuffle, and no other deck\'s', () => {
  saveResumeCardIndex('abc', 240);
  saveResumeCardIndex('abc#123', 11);
  saveResumeCardIndex('abcd', 5);
  clearDeckPositions('abc');
  assert.equal(loadResumeCardIndex('abc'), null);
  assert.equal(loadResumeCardIndex('abc#123'), null);
  assert.equal(loadResumeCardIndex('abcd'), 5);
});
