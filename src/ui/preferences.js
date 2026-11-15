// Session settings (timers, direction, order, target-repeat, TTS toggle,
// target/native language) are remembered across visits so the user doesn't
// have to re-enter them every time. Target language is still deck-specific
// in principle, but most people study one language across many decks, so a
// remembered value is used whenever a given deck doesn't let us infer its
// language directly (see settings.js's inferTargetLangCode).
const STORAGE_KEY = 'language-listen:preferences';

export function loadPreferences() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {}; // localStorage unavailable (private browsing, disabled, quota) — fall back to defaults.
  }
}

export function savePreferences(partial) {
  try {
    const current = loadPreferences();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...current, ...partial }));
  } catch {
    // Non-fatal — the session can proceed without persisted preferences.
  }
}
