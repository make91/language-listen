// Session settings that aren't tied to a specific deck's content (timers,
// direction, order, repetitions, native language, TTS toggle) are remembered
// across visits so the user doesn't have to re-enter them every time.
// Target language is deliberately excluded — it depends on whatever deck was
// just loaded, not a personal preference.
const STORAGE_KEY = 'anki-stream:preferences';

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
