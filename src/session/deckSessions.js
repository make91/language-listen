// Each deck's last started session, so the home screen can resume any deck
// in one tap instead of going through the field mapping and settings screens
// again: a Resume button on the deck's row, and a large Resume card for the
// most recent one. A record holds exactly what those two screens produced:
// the field mapping overrides (by model id) and the settings object handed to
// the player, per deck because each deck has its own language and voice. The
// card to resume at is not here: that is the deck's own resume position
// (session/progress.js), which the native player keeps up to date.
const STORAGE_KEY = 'language-listen:deck-sessions';
// Before 2026-12-14 only the most recent session was kept, under this key.
const OLD_KEY = 'language-listen:last-session';

function parse(record) {
  if (!record?.deckKey || !record.settings || !Array.isArray(record.overrides)) return null;
  return { ...record, overrides: new Map(record.overrides) };
}

// Stored form: { [deckKey]: record with overrides as [modelId, mapping] pairs }.
function loadAll() {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
    const old = localStorage.getItem(OLD_KEY);
    if (old) {
      const record = JSON.parse(old);
      if (record?.deckKey && !all[record.deckKey]) all[record.deckKey] = record;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
      localStorage.removeItem(OLD_KEY);
    }
    return all;
  } catch {
    return {};
  }
}

function saveAll(all) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Non-fatal — the home screen just won't offer to resume.
  }
}

// deckKey: the key the home screen's Recent decks use, i.e. the app's stored
// copy's id in the Android app and the content hash in a browser (in practice
// the same value: the app names its copies by their SHA-256, and a ready-made
// deck's catalogue entry carries the same hash).
// packUrl: a ready-made deck's address on the website, where it has no stored copy.
export function saveDeckSession({ deckKey, deckName, cardCount, overrides, settings, packUrl = null }) {
  if (!deckKey) return;
  const all = loadAll();
  all[deckKey] = { deckKey, deckName, cardCount, overrides: [...overrides], settings, packUrl, savedAt: Date.now() };
  saveAll(all);
}

export function loadDeckSession(deckKey) {
  if (!deckKey) return null;
  return parse(loadAll()[deckKey]);
}

// Every deck's session, most recent first.
export function loadDeckSessions() {
  return Object.values(loadAll())
    .map(parse)
    .filter(Boolean)
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
}

export function clearDeckSession(deckKey) {
  const all = loadAll();
  if (!(deckKey in all)) return;
  delete all[deckKey];
  saveAll(all);
}

// A deck replaced by its update keeps its session under the new copy's key.
export function moveDeckSession(from, to) {
  const all = loadAll();
  if (!all[from]) return;
  all[to] = { ...all[from], deckKey: to, packUrl: null };
  delete all[from];
  saveAll(all);
}
