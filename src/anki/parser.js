import { unzipSync } from 'fflate';
import initSqlJs from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

let sqlJsPromise;
function loadSqlJs() {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({ locateFile: () => sqlWasmUrl });
  }
  return sqlJsPromise;
}

const AUDIO_MIME_TYPES = {
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  webm: 'audio/webm',
  flac: 'audio/flac',
};

function guessAudioMime(filename) {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_MIME_TYPES[ext] ?? 'audio/mpeg';
}

// Anki fields are HTML. We only need the plain text for MVP display/TTS,
// so decode entities and drop tags via a detached (never-inserted) element.
function stripHtml(html) {
  const el = document.createElement('div');
  el.innerHTML = html;
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function truncate(text, max = 80) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function previewText(rawField) {
  return truncate(stripHtml(rawField.replace(/\[sound:[^\]]+\]/g, '')));
}

// Returns the field's text plus any referenced media filenames (not yet
// resolved to playable URLs — see createMediaResolver for why that's lazy).
function extractField(rawField, knownFilenames) {
  const soundMatches = [...rawField.matchAll(/\[sound:([^\]]+)\]/g)];
  const audioFiles = soundMatches.map(([, filename]) => filename).filter((filename) => knownFilenames.has(filename));
  const withoutSound = rawField.replace(/\[sound:[^\]]+\]/g, '');
  return { text: stripHtml(withoutSound), audioFiles };
}

// Anki note types name their fields freely, and field order varies a lot
// between decks (a "front"/"back" position-0/1 guess is only right by luck).
// Match well-known names first; only fall back to position 0/1 when nothing
// recognizable is found. Even this is just a best-effort guess — the UI lets
// the user confirm or override it per model before cards are built.
function findFieldIndex(names, matchers) {
  for (const matcher of matchers) {
    const index = names.findIndex(matcher);
    if (index !== -1) return index;
  }
  return -1;
}

function pickFrontBackIndices(fieldNames) {
  const names = fieldNames.map((name) => name.trim().toLowerCase());

  const frontIndex = findFieldIndex(names, [
    (n) => n === 'front',
    (n) => n === 'sentence',
    (n) => n === 'expression',
    (n) => n === 'word',
    (n) => n === 'question',
  ]);

  const backIndex = findFieldIndex(names, [
    (n) => n === 'back',
    (n) => /\benglish\b/.test(n),
    (n) => n.includes('translation'),
    (n) => n === 'meaning',
    (n) => n === 'definition',
    (n) => n === 'answer',
  ]);

  return {
    front: frontIndex !== -1 ? frontIndex : 0,
    back: backIndex !== -1 ? backIndex : 1,
  };
}

// Whether a field actually carries [sound:] references is directly
// checkable from note content, and far more reliable than guessing from the
// field's name — the same field name ("sentence", "translation", ...) has
// meant different things in different decks, but audio content doesn't lie.
// Checked across every note in the model, since one sample note isn't
// guaranteed to have audio in every field that normally carries it.
function detectFieldsWithAudio(fieldCount, notes) {
  const hasAudio = new Array(fieldCount).fill(false);
  for (let index = 0; index < fieldCount; index++) {
    hasAudio[index] = notes.some((note) => /\[sound:/.test(note.fields[index] ?? ''));
  }
  return hasAudio;
}

// Some decks (e.g. language-learning templates) include an explicit field
// naming the target language, either as a code ("sv") or a full name
// ("Swedish") — a much stronger signal than guessing from the deck's title.
function findLanguageHint(fieldNames, fieldSamples) {
  const names = fieldNames.map((name) => name.trim().toLowerCase());
  const codeIndex = names.findIndex((n) => n === 'language code' || n === 'lang code');
  if (codeIndex !== -1 && fieldSamples[codeIndex]) return fieldSamples[codeIndex];
  const nameIndex = names.findIndex((n) => n === 'language');
  if (nameIndex !== -1 && fieldSamples[nameIndex]) return fieldSamples[nameIndex];
  return null;
}

const COLLECTION_KEYS = ['collection.anki21', 'collection.anki2'];

function hasNewerFormatOnly(zipBytes) {
  const probe = unzipSync(zipBytes, { filter: (file) => file.name === 'collection.anki21b' });
  return !!probe['collection.anki21b'];
}

// Content fingerprint used to recognize "the same deck" across separate
// upload sessions (for resume position — see session/progress.js). Requires
// a secure context (HTTPS/localhost); resume is simply unavailable without
// one rather than a hard failure.
async function hashArrayBuffer(arrayBuffer) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Reads the deck's structure (models, fields, note text) without touching
// any media payload — decks can be hundreds of MB of audio, and none of
// that needs to be decompressed until a specific clip is about to play.
export async function inspectApkg(arrayBuffer) {
  const deckHash = await hashArrayBuffer(arrayBuffer);
  const zipBytes = new Uint8Array(arrayBuffer);
  const essentials = unzipSync(zipBytes, {
    filter: (file) => COLLECTION_KEYS.includes(file.name) || file.name === 'media',
  });

  const collectionKey = COLLECTION_KEYS.find((key) => essentials[key]);
  if (!collectionKey) {
    if (hasNewerFormatOnly(zipBytes)) {
      throw new Error(
        'This deck was exported with a newer Anki format that Language Listen cannot read yet. ' +
          'Re-export from Anki with "Support older Anki versions" enabled.'
      );
    }
    throw new Error('Could not find an Anki collection database inside this .apkg file.');
  }

  const filenameToIndex = new Map();
  if (essentials['media']) {
    const manifest = JSON.parse(new TextDecoder().decode(essentials['media']));
    for (const [index, filename] of Object.entries(manifest)) filenameToIndex.set(filename, index);
  }

  const SQL = await loadSqlJs();
  const db = new SQL.Database(essentials[collectionKey]);

  let deckName = 'Imported Deck';
  let deckDescription = '';
  const modelsById = new Map();

  const colRow = db.exec('SELECT decks, models FROM col LIMIT 1')[0]?.values?.[0];
  if (colRow) {
    const decks = JSON.parse(colRow[0]);
    const names = Object.values(decks)
      .map((deck) => deck.name)
      .filter((name) => name && name !== 'Default');
    if (names.length) deckName = names.join(', ');
    // A deck's description, as plain text: the catalogue decks carry their Tatoeba credit there (scripts/build-packs).
    deckDescription = Object.values(decks)
      .filter((deck) => deck.name && deck.name !== 'Default')
      .map((deck) => stripHtml(deck.desc ?? '').trim())
      .filter(Boolean)
      .join(' ');

    const models = JSON.parse(colRow[1]);
    for (const model of Object.values(models)) {
      if (model.type === 1) continue; // cloze notes are out of scope for MVP
      const fieldNames = model.flds.map((field) => field.name);
      const { front, back } = pickFrontBackIndices(fieldNames);
      modelsById.set(String(model.id), {
        id: String(model.id),
        name: model.name,
        fieldNames,
        guessFront: front,
        guessBack: back,
        guessReading: pickReadingIndex(fieldNames, front, back),
      });
    }
  }

  const notesResult = db.exec('SELECT id, mid, flds FROM notes');
  const noteRows = notesResult[0]?.values ?? [];
  db.close();

  const notesByModel = new Map();
  for (const [id, mid, flds] of noteRows) {
    const modelId = String(mid);
    if (!modelsById.has(modelId)) continue;
    if (!notesByModel.has(modelId)) notesByModel.set(modelId, []);
    notesByModel.get(modelId).push({ id, fields: flds.split('\x1f') });
  }

  const models = [...modelsById.values()]
    .filter((model) => notesByModel.has(model.id))
    .map((model) => {
      const notes = notesByModel.get(model.id);
      const sampleFields = notes[0].fields;
      const fieldSamples = model.fieldNames.map((_, index) => previewText(sampleFields[index] ?? ''));
      const fieldHasAudio = detectFieldsWithAudio(model.fieldNames.length, notes);
      // Suggest whichever audio-bearing fields aren't already covered by the
      // guessed front/back text fields (those pick up their own inline
      // [sound:] tags automatically — see extractField).
      const guessAudioOnly = fieldHasAudio
        .map((has, index) => (has && index !== model.guessFront && index !== model.guessBack ? index : -1))
        .filter((index) => index !== -1);
      return {
        ...model,
        noteCount: notes.length,
        fieldSamples,
        fieldHasAudio,
        guessAudioOnly,
        sampleFront: fieldSamples[model.guessFront] ?? '',
        sampleBack: fieldSamples[model.guessBack] ?? '',
        languageHint: findLanguageHint(model.fieldNames, fieldSamples),
      };
    });

  // First explicit language hint found across this deck's note types, if any.
  const languageHint = models.map((model) => model.languageHint).find(Boolean) ?? null;

  return { deckName, deckDescription, models, notesByModel, zipBytes, filenameToIndex, languageHint, deckHash };
}

// A field showing how the target side is pronounced (romaji for Japanese,
// pinyin for Chinese): displayed, never spoken. -1 when there is none. It is
// the one shown field ticked by default; the user can tick more (New words…).
const READING_FIELD_NAMES = ['reading', 'romaji', 'romanization', 'romanisation', 'transliteration', 'pinyin', 'pronunciation'];

function pickReadingIndex(fieldNames, frontIndex, backIndex) {
  const names = fieldNames.map((name) => name.trim().toLowerCase());
  return names.findIndex((n, index) => index !== frontIndex && index !== backIndex && READING_FIELD_NAMES.includes(n));
}

// The fields shown under the sentence but never spoken, as field indices. A
// mapping saved before several could be shown has a single `reading` index
// (-1 for none) instead of `shown`.
export function shownFields(mapping) {
  if (Array.isArray(mapping?.shown)) return mapping.shown;
  return mapping?.reading >= 0 ? [mapping.reading] : [];
}

// Builds the final flat card list using the user-confirmed (or guessed)
// front/back/audio/shown field mapping per note model.
export function buildDeck({ deckName, deckDescription = '', models, notesByModel, zipBytes, filenameToIndex }, overrides = new Map()) {
  const cards = [];
  for (const model of models) {
    const mapping = overrides.get(model.id) ?? {
      front: model.guessFront,
      back: model.guessBack,
      audioOnly: model.guessAudioOnly,
      shown: model.guessReading >= 0 ? [model.guessReading] : [],
    };
    const shown = shownFields(mapping);
    for (const note of notesByModel.get(model.id) ?? []) {
      const front = extractField(note.fields[mapping.front] ?? '', filenameToIndex);
      const back = extractField(note.fields[mapping.back] ?? '', filenameToIndex);
      for (const index of mapping.audioOnly) {
        front.audioFiles.push(...extractField(note.fields[index] ?? '', filenameToIndex).audioFiles);
      }
      const frontEmpty = !front.text && !front.audioFiles.length;
      const backEmpty = !back.text && !back.audioFiles.length;
      if (frontEmpty || backEmpty) continue; // a side with nothing to show/play/read isn't a usable card
      cards.push({
        id: note.id,
        front: front.text,
        back: back.text,
        frontAudio: front.audioFiles,
        backAudio: back.audioFiles,
        // The shown fields belong to the target (front) side, one line each
        // (romaji, New words…); empty when none is chosen.
        reading: shown
          .map((index) => extractField(note.fields[index] ?? '', filenameToIndex).text)
          .filter(Boolean)
          .join('\n'),
      });
    }
  }

  return { name: deckName, description: deckDescription, cards, media: createMediaResolver(zipBytes, filenameToIndex) };
}

// Decompresses one media file the first time it's actually needed for
// playback, then caches the resulting blob URL for the rest of the session.
function createMediaResolver(zipBytes, filenameToIndex) {
  const cache = new Map();
  return {
    async resolve(filename) {
      if (cache.has(filename)) return cache.get(filename);
      const index = filenameToIndex.get(filename);
      if (index === undefined) return null;
      const extracted = unzipSync(zipBytes, { filter: (file) => file.name === index });
      const bytes = extracted[index];
      if (!bytes) return null;
      const url = URL.createObjectURL(new Blob([bytes], { type: guessAudioMime(filename) }));
      cache.set(filename, url);
      return url;
    },
  };
}
