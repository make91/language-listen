// The deck catalogue's logic (src/catalogue/catalogue.js): an index that is
// read for years by apps of every age, so a bad entry or a newer format must
// never empty the list; and the per-pack state the screen is drawn from.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIndex,
  describePacks,
  baseLanguage,
  fetchIndex,
  loadCachedIndex,
  formatSize,
  INDEX_URL,
  cachedIndexIsFresh,
  INDEX_MAX_AGE_MS,
  catalogueShown,
  setCatalogueShown,
} from '../src/catalogue/catalogue.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);

const pack = (over = {}) => ({
  id: 'swedish',
  lang: 'sv',
  name: 'Swedish',
  description: 'Everyday sentences',
  cards: 10000,
  bytes: 900000,
  sha256: HASH_A,
  url: 'swedish-aaaaaaaaaaaa.apkg',
  ...over,
});

const index = (packs, over = {}) => ({ format: 1, attribution: 'Tatoeba', packs, ...over });

beforeEach(() => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
});

test('pack URLs resolve against the index URL', () => {
  const parsed = parseIndex(index([pack()]), INDEX_URL);
  assert.equal(parsed.packs[0].url, 'https://marcuskivi.com/language-listen/packs/swedish-aaaaaaaaaaaa.apkg');
  assert.equal(parsed.attribution, 'Tatoeba');
});

test('a bad entry is dropped on its own, the rest stay', () => {
  const parsed = parseIndex(
    index([
      pack(),
      pack({ id: 'greek', lang: 'el', name: 'Greek', sha256: 'not-a-hash' }),
      pack({ id: 'finnish', lang: 'fi', name: 'Finnish', sha256: HASH_B, url: undefined }),
      { nonsense: true },
      null,
      pack({ id: 'japanese', lang: 'ja', name: 'Japanese', sha256: HASH_C }),
    ])
  );
  assert.deepEqual(parsed.packs.map((p) => p.id), ['swedish', 'japanese']);
});

test('a repeated id keeps the first entry', () => {
  const parsed = parseIndex(index([pack(), pack({ sha256: HASH_B })]));
  assert.equal(parsed.packs.length, 1);
  assert.equal(parsed.packs[0].sha256, HASH_A);
});

test('an index of a newer format, or no index at all, is not read', () => {
  assert.equal(parseIndex(index([pack()], { format: 2 })), null);
  assert.equal(parseIndex({ packs: [pack()] }), null);
  assert.equal(parseIndex('<html>'), null);
  assert.equal(parseIndex(null), null);
});

test('Android legacy codes and regions reduce to the language', () => {
  assert.equal(baseLanguage('sv-SE'), 'sv');
  assert.equal(baseLanguage('sv_SE'), 'sv');
  assert.equal(baseLanguage('iw-IL'), 'he');
  assert.equal(baseLanguage('JA'), 'ja');
});

test('voice: ready, installable or missing, matched on the language part', () => {
  const packs = parseIndex(
    index([
      pack(),
      pack({ id: 'greek', lang: 'el', name: 'Greek', sha256: HASH_B }),
      pack({ id: 'hebrew', lang: 'he', name: 'Hebrew', sha256: HASH_C }),
    ])
  ).packs;
  const described = describePacks(packs, { ready: ['sv-SE', 'en-US'], installable: ['el-GR'] });
  const voice = Object.fromEntries(described.map((p) => [p.id, p.voice]));
  assert.deepEqual(voice, { swedish: 'ready', greek: 'installable', hebrew: 'missing' });
});

test('packs that can play now come first, then by name', () => {
  const packs = parseIndex(
    index([
      pack({ id: 'a', lang: 'el', name: 'Greek', sha256: HASH_A }),
      pack({ id: 'b', lang: 'sv', name: 'Swedish', sha256: HASH_B }),
      pack({ id: 'c', lang: 'fi', name: 'Finnish', sha256: HASH_C }),
    ])
  ).packs;
  const order = describePacks(packs, { ready: ['sv-SE', 'fi-FI'] }).map((p) => p.name);
  assert.deepEqual(order, ['Finnish', 'Swedish', 'Greek']);
});

test('on the device: the same file is current, an older one of the same pack is outdated', () => {
  const packs = parseIndex(index([pack()])).packs;
  assert.equal(describePacks(packs, {}, [])[0].local, 'none');

  const current = describePacks(packs, {}, [{ deckId: HASH_A, packId: 'swedish' }])[0];
  assert.equal(current.local, 'current');
  assert.equal(current.localDeckId, HASH_A);

  const outdated = describePacks(packs, {}, [{ deckId: HASH_B, packId: 'swedish' }])[0];
  assert.equal(outdated.local, 'outdated');
  assert.equal(outdated.localDeckId, HASH_B);

  // Some other deck that isn't this pack.
  assert.equal(describePacks(packs, {}, [{ deckId: HASH_B, packId: null }])[0].local, 'none');
});

test('a fetched index is kept for offline use; a failed fetch keeps the old one', async () => {
  assert.equal(loadCachedIndex(), null);
  const ok = async () => ({ ok: true, status: 200, json: async () => index([pack()]) });
  await fetchIndex({ fetchImpl: ok });
  assert.equal(loadCachedIndex().packs[0].id, 'swedish');

  const down = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(fetchIndex({ fetchImpl: down }));
  const newer = async () => ({ ok: true, status: 200, json: async () => index([pack()], { format: 9 }) });
  await assert.rejects(fetchIndex({ fetchImpl: newer }));
  assert.equal(loadCachedIndex().packs[0].id, 'swedish');
});

test('sizes', () => {
  assert.equal(formatSize(900 * 1024), '900 kB');
  assert.equal(formatSize(1.2 * 1024 * 1024), '1.2 MB');
  assert.equal(formatSize(null), '');
});

test('the licence address is kept only as an https link', () => {
  const url = 'https://creativecommons.org/licenses/by/2.0/fr/';
  assert.equal(parseIndex(index([pack()], { license: url }), INDEX_URL).license, url);
  assert.equal(parseIndex(index([pack()], { license: 'javascript:alert(1)' }), INDEX_URL).license, '');
  assert.equal(parseIndex(index([pack()]), INDEX_URL).license, '');
});

test('a list fetched within the hour is fresh, an older one or none is not', async () => {
  assert.equal(cachedIndexIsFresh(), false);
  const ok = async () => ({ ok: true, status: 200, json: async () => index([pack()]) });
  const before = Date.now();
  await fetchIndex({ fetchImpl: ok });
  assert.equal(cachedIndexIsFresh(), true);
  assert.equal(cachedIndexIsFresh(INDEX_MAX_AGE_MS, before + INDEX_MAX_AGE_MS + 1000), false);
});

test('the ready-made languages are shown until hidden, and shown again', () => {
  assert.equal(catalogueShown(), true);
  setCatalogueShown(false);
  assert.equal(catalogueShown(), false);
  setCatalogueShown(true);
  assert.equal(catalogueShown(), true);
});
