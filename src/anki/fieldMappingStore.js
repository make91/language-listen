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

// The fields shown under the sentence but never spoken, as field indices. A
// mapping saved before several could be shown has a single `reading` index
// (-1 for none) instead of `shown`.
export function shownFields(mapping) {
  if (Array.isArray(mapping?.shown)) return mapping.shown;
  return mapping?.reading >= 0 ? [mapping.reading] : [];
}

// A model's mapping to start from: the one saved for this deck, else the
// parser's guess (romaji and the like shown, nothing else).
export function initialMapping(deckHash, model) {
  const saved = loadFieldMapping(deckHash, model.id);
  if (saved) return { front: saved.front, back: saved.back, audioOnly: [...(saved.audioOnly ?? [])], shown: [...shownFields(saved)] };
  return { front: model.guessFront, back: model.guessBack, audioOnly: [...model.guessAudioOnly], shown: model.guessReading >= 0 ? [model.guessReading] : [] };
}
