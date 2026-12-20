// The most recently started session, so the home screen can offer to resume
// it in one tap instead of going through the field mapping and settings
// screens again. Holds exactly what those two screens produced: the field
// mapping overrides (by model id) and the settings object handed to the
// player. The card to resume at is not here: that is the deck's own resume
// position (session/progress.js), which the native player keeps up to date.
const STORAGE_KEY = 'language-listen:last-session';

// deckKey: the key the home screen's Recent decks use, i.e. the app's stored
// copy's id in the Android app and the content hash in a browser (in practice
// the same value: the app names its copies by their SHA-256).
// packUrl: a ready-made deck's address on the website, where it has no stored copy.
export function saveLastSession({ deckKey, deckName, cardCount, overrides, settings, packUrl = null }) {
  if (!deckKey) return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ deckKey, deckName, cardCount, overrides: [...overrides], settings, packUrl, savedAt: Date.now() })
    );
  } catch {
    // Non-fatal — the home screen just won't offer to resume.
  }
}

export function loadLastSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const last = JSON.parse(raw);
    if (!last?.deckKey || !last.settings || !Array.isArray(last.overrides)) return null;
    return { ...last, overrides: new Map(last.overrides) };
  } catch {
    return null;
  }
}

export function clearLastSession(deckKey) {
  try {
    const last = loadLastSession();
    if (last && (deckKey === undefined || last.deckKey === deckKey)) localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}
