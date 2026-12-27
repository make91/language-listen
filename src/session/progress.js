// Resume position per deck, keyed by a content hash (see anki/parser.js) so
// it survives across separate "upload the same .apkg again" sessions — there
// is no persistent deck library, every session re-parses the file fresh.
const STORAGE_KEY = 'language-listen:resume-positions';

function loadAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {}; // localStorage unavailable — resume just won't be offered.
  }
}

function saveAll(map) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Non-fatal — the session can proceed without persisted progress.
  }
}

export function loadResumeCardIndex(deckHash) {
  if (!deckHash) return null;
  const value = loadAll()[deckHash];
  return typeof value === 'number' ? value : null;
}

export function saveResumeCardIndex(deckHash, cardIndex) {
  if (!deckHash) return;
  const all = loadAll();
  all[deckHash] = cardIndex;
  saveAll(all);
}

// Every place kept for a deck: in order (its own key) and each shuffle (key#seed).
export function clearDeckPositions(deckKey) {
  if (!deckKey) return;
  const all = loadAll();
  for (const key of Object.keys(all)) if (key === deckKey || key.startsWith(`${deckKey}#`)) delete all[key];
  saveAll(all);
}

export function clearResumeCardIndex(deckHash) {
  if (!deckHash) return;
  const all = loadAll();
  delete all[deckHash];
  saveAll(all);
}
