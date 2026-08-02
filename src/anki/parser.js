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

function extractField(rawField, mediaByFilename) {
  const soundMatches = [...rawField.matchAll(/\[sound:([^\]]+)\]/g)];
  const audio = soundMatches
    .map(([, filename]) => mediaByFilename.get(filename))
    .filter(Boolean);
  const withoutSound = rawField.replace(/\[sound:[^\]]+\]/g, '');
  return { text: stripHtml(withoutSound), audio };
}

// Anki note types name their fields freely, and field order varies a lot
// between decks (a "front"/"back" position-0/1 guess is only right by luck).
// Match well-known names first; only fall back to position 0/1 when nothing
// recognizable is found.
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

// Some decks keep audio in its own field (e.g. "Audio") separate from the
// sentence/front text it belongs to, instead of an inline [sound:] tag.
function findAudioOnlyIndices(fieldNames, excludeIndices) {
  return fieldNames.reduce((indices, name, index) => {
    if (excludeIndices.has(index)) return indices;
    const normalized = name.trim().toLowerCase();
    if (normalized.includes('audio') || normalized.includes('sound')) indices.push(index);
    return indices;
  }, []);
}

export async function parseApkg(arrayBuffer) {
  const zip = unzipSync(new Uint8Array(arrayBuffer));

  const collectionKey = ['collection.anki21', 'collection.anki2'].find((key) => zip[key]);
  if (!collectionKey) {
    if (zip['collection.anki21b']) {
      throw new Error(
        'This deck was exported with a newer Anki format that Anki Stream cannot read yet. ' +
          'Re-export from Anki with "Support older Anki versions" enabled.'
      );
    }
    throw new Error('Could not find an Anki collection database inside this .apkg file.');
  }

  const mediaByFilename = new Map();
  if (zip['media']) {
    const manifest = JSON.parse(new TextDecoder().decode(zip['media']));
    for (const [index, filename] of Object.entries(manifest)) {
      const bytes = zip[index];
      if (!bytes) continue;
      const blob = new Blob([bytes], { type: guessAudioMime(filename) });
      mediaByFilename.set(filename, URL.createObjectURL(blob));
    }
  }

  const SQL = await loadSqlJs();
  const db = new SQL.Database(zip[collectionKey]);

  let deckName = 'Imported Deck';
  const modelsById = new Map();

  const colResult = db.exec('SELECT decks, models FROM col LIMIT 1');
  const colRow = colResult[0]?.values?.[0];
  if (colRow) {
    const decks = JSON.parse(colRow[0]);
    const names = Object.values(decks)
      .map((deck) => deck.name)
      .filter((name) => name && name !== 'Default');
    if (names.length) deckName = names.join(', ');

    const models = JSON.parse(colRow[1]);
    for (const model of Object.values(models)) {
      if (model.type === 1) continue; // cloze notes are out of scope for MVP
      const fieldNames = model.flds.map((field) => field.name);
      const { front, back } = pickFrontBackIndices(fieldNames);
      const audioOnly = findAudioOnlyIndices(fieldNames, new Set([front, back]));
      modelsById.set(String(model.id), { front, back, audioOnly });
    }
  }

  const notesResult = db.exec('SELECT id, mid, flds FROM notes');
  const noteRows = notesResult[0]?.values ?? [];

  const cards = [];
  for (const [id, mid, flds] of noteRows) {
    const model = modelsById.get(String(mid));
    if (!model) continue; // unknown or cloze model
    const fields = flds.split('\x1f');
    const front = extractField(fields[model.front] ?? '', mediaByFilename);
    const back = extractField(fields[model.back] ?? '', mediaByFilename);
    for (const index of model.audioOnly) {
      front.audio.push(...extractField(fields[index] ?? '', mediaByFilename).audio);
    }
    if (!front.text && !front.audio.length && !back.text && !back.audio.length) continue;
    cards.push({ id, front: front.text, back: back.text, frontAudio: front.audio, backAudio: back.audio });
  }

  db.close();

  return { name: deckName, cards };
}
