// Manually corrected field mappings (Target/Native/Extra-audio field), keyed
// by deck content hash + model id — so re-uploading the same .apkg later
// defaults to whatever was picked last time instead of the auto-guess again,
// which can be wrong (see parser.js's pickFrontBackIndices/detectFieldsWithAudio).
const STORAGE_KEY = 'language-listen:field-mappings';

function loadAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {}; // localStorage unavailable — falls back to the auto-guess every time.
  }
}

function saveAll(data) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Non-fatal — the session can proceed without persisted field mappings.
  }
}

export function loadFieldMapping(deckHash, modelId) {
  if (!deckHash) return null;
  return loadAll()[deckHash]?.[modelId] ?? null;
}

export function saveFieldMapping(deckHash, modelId, mapping) {
  if (!deckHash) return;
  const all = loadAll();
  all[deckHash] = { ...all[deckHash], [modelId]: mapping };
  saveAll(all);
}
