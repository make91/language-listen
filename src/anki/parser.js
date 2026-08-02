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
  const clozeModelIds = new Set();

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
      if (model.type === 1) clozeModelIds.add(String(model.id));
    }
  }

  const notesResult = db.exec('SELECT id, mid, flds FROM notes');
  const noteRows = notesResult[0]?.values ?? [];

  const cards = [];
  for (const [id, mid, flds] of noteRows) {
    if (clozeModelIds.has(String(mid))) continue;
    const fields = flds.split('\x1f');
    const front = extractField(fields[0] ?? '', mediaByFilename);
    const back = extractField(fields[1] ?? '', mediaByFilename);
    if (!front.text && !front.audio.length && !back.text && !back.audio.length) continue;
    cards.push({ id, front: front.text, back: back.text, frontAudio: front.audio, backAudio: back.audio });
  }

  db.close();

  return { name: deckName, cards };
}
