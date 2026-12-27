// The deck catalogue (DECK-CATALOGUE.md): ready-made decks listed by an index
// on marcuskivi.com. This module is the logic only — reading and checking the
// index, keeping the last good copy, and working out for each pack whether
// the phone can speak it and whether it is already on the device. The screen
// is ui/catalogue.js.

// Compiled into every APK and read for years: this address never moves. A
// move to another host happens behind it (DNS or a redirect).
export const INDEX_URL = 'https://marcuskivi.com/language-listen/packs/index.json';

// The highest index format this app understands. An index with a higher one
// is skipped (the cached one, if any, is shown instead).
export const INDEX_FORMAT = 1;

const CACHE_KEY = 'language-listen:catalogue-index';

// A Vite build can point at the unlisted test index:
// VITE_PACKS_INDEX_URL=https://marcuskivi.com/language-listen/packs/index-test.json
export function indexUrl() {
  return import.meta.env?.VITE_PACKS_INDEX_URL || INDEX_URL;
}

const SHA256 = /^[0-9a-f]{64}$/;

function isPack(entry) {
  return (
    entry &&
    typeof entry.id === 'string' &&
    entry.id &&
    typeof entry.lang === 'string' &&
    entry.lang &&
    typeof entry.name === 'string' &&
    entry.name &&
    typeof entry.url === 'string' &&
    entry.url &&
    typeof entry.sha256 === 'string' &&
    SHA256.test(entry.sha256)
  );
}

// Returns {packs, attribution, license, updated}, or null for an index this app can't
// read. A malformed entry is dropped on its own, so one mistake in the index
// never empties the whole list. Pack URLs are resolved against the index's.
export function parseIndex(json, baseUrl = indexUrl()) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.packs)) return null;
  if (typeof json.format !== 'number' || json.format > INDEX_FORMAT) return null;
  const seen = new Set();
  const packs = [];
  for (const entry of json.packs) {
    if (!isPack(entry) || seen.has(entry.id)) continue;
    let url;
    try {
      url = new URL(entry.url, baseUrl).href;
    } catch {
      continue;
    }
    seen.add(entry.id);
    packs.push({
      id: entry.id,
      lang: entry.lang,
      name: entry.name,
      description: typeof entry.description === 'string' ? entry.description : '',
      cards: Number.isFinite(entry.cards) ? entry.cards : null,
      bytes: Number.isFinite(entry.bytes) ? entry.bytes : null,
      sha256: entry.sha256,
      url,
    });
  }
  return {
    packs,
    attribution: typeof json.attribution === 'string' ? json.attribution : '',
    // The licence's address, linked from the credit: only an https link, since it becomes a link in the page.
    license: typeof json.license === 'string' && /^https:\/\//.test(json.license) ? json.license : '',
    updated: typeof json.updated === 'string' ? json.updated : '',
  };
}

export function loadCachedIndex() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { json, url } = JSON.parse(raw);
    return parseIndex(json, url);
  } catch {
    return null;
  }
}

// Whether the saved list was fetched within maxAgeMs: the deck list asks the
// server at most once an hour (2026-12-23), not every time it is drawn.
export const INDEX_MAX_AGE_MS = 60 * 60 * 1000;
export function cachedIndexIsFresh(maxAgeMs = INDEX_MAX_AGE_MS, now = Date.now()) {
  try {
    const { fetchedAt } = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') ?? {};
    return typeof fetchedAt === 'number' && now - fetchedAt >= 0 && now - fetchedAt < maxAgeMs;
  } catch {
    return false;
  }
}

// Whether the ready-made decks are listed at all (Settings): someone who only
// plays their own decks can hide them, and then their list isn't fetched either.
const HIDDEN_KEY = 'language-listen:catalogue-hidden';
export const CATALOGUE_SHOWN_EVENT = 'language-listen:catalogue-shown';
export function catalogueShown() {
  try {
    return localStorage.getItem(HIDDEN_KEY) !== '1';
  } catch {
    return true;
  }
}
export function setCatalogueShown(shown) {
  try {
    if (shown) localStorage.removeItem(HIDDEN_KEY);
    else localStorage.setItem(HIDDEN_KEY, '1');
  } catch {
    // Non-fatal: the choice lasts until the page is closed.
  }
  globalThis.dispatchEvent?.(new Event(CATALOGUE_SHOWN_EVENT));
}

function saveCachedIndex(json, url) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ json, url, fetchedAt: Date.now() }));
  } catch {
    // Non-fatal: next time starts without a saved list.
  }
}

// Fetches the index; on success the raw JSON is kept for offline use. Throws
// when it can't be fetched or read, so the caller keeps whatever it showed.
export async function fetchIndex({ fetchImpl = globalThis.fetch, url = indexUrl() } = {}) {
  const response = await fetchImpl(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`The deck list answered ${response.status}`);
  const json = await response.json();
  const index = parseIndex(json, url);
  if (!index) throw new Error('This deck list needs a newer version of the app');
  saveCachedIndex(json, url);
  return index;
}

// The language part of a code, with the old Java codes Android may still
// report mapped to today's ("iw-IL" → "he").
const LEGACY = { iw: 'he', in: 'id', ji: 'yi', tl: 'fil' };
export function baseLanguage(code) {
  const base = String(code ?? '').toLowerCase().split(/[-_]/)[0];
  return LEGACY[base] ?? base;
}

// For each pack: voice 'ready' | 'installable' | 'missing', and on the device
// 'none' | 'current' | 'outdated' (with the deckId to open or replace).
// localDecks: [{deckId, packId}] from the app's deck store.
// Ordered with the ones that can play now first, then by name.
export function describePacks(packs, { ready = [], installable = [] } = {}, localDecks = []) {
  const readySet = new Set(ready.map(baseLanguage));
  const installableSet = new Set(installable.map(baseLanguage));
  const rank = { ready: 0, installable: 1, missing: 1 };
  return packs
    .map((pack) => {
      const lang = baseLanguage(pack.lang);
      const voice = readySet.has(lang) ? 'ready' : installableSet.has(lang) ? 'installable' : 'missing';
      const current = localDecks.find((d) => d.deckId === pack.sha256);
      const older = localDecks.find((d) => d.packId === pack.id && d.deckId !== pack.sha256);
      const local = current ? 'current' : older ? 'outdated' : 'none';
      return { ...pack, voice, local, localDeckId: current?.deckId ?? older?.deckId ?? null };
    })
    .sort((a, b) => rank[a.voice] - rank[b.voice] || a.name.localeCompare(b.name));
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// The language's name in English, from its code ("sv" → "Swedish").
export function languageName(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(baseLanguage(code)) ?? code;
  } catch {
    return code;
  }
}
