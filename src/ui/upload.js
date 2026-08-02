import { inspectApkg } from '../anki/parser.js';
import { isFileSystemAccessSupported, saveDeckHandle, listSavedDecks, removeSavedDeck } from '../anki/deckLibrary.js';
import { escapeHtml } from './escapeHtml.js';

const APKG_PICKER_OPTIONS = {
  types: [{ description: 'Anki deck', accept: { 'application/octet-stream': ['.apkg'] } }],
};

function recentDeckRow(deck) {
  return `
    <div data-deck-hash="${deck.deckHash}" class="flex items-center justify-between gap-3 rounded-lg bg-slate-900 border border-slate-800 px-4 py-3">
      <div class="min-w-0">
        <p class="truncate font-medium">${escapeHtml(deck.name)}</p>
        <p class="text-xs text-slate-500">${deck.cardCount} card${deck.cardCount === 1 ? '' : 's'}</p>
      </div>
      <div class="flex gap-2 shrink-0">
        <button data-role="open-recent" class="text-sm rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 font-medium">Open</button>
        <button data-role="remove-recent" class="text-sm rounded-lg border border-slate-700 px-3 py-1.5 hover:border-slate-500">Remove</button>
      </div>
    </div>
  `;
}

export async function renderUpload(container, { onDeckInspected }) {
  let savedDecks = [];
  try {
    savedDecks = await listSavedDecks();
    console.log(`Anki Stream: loaded ${savedDecks.length} remembered deck(s) from IndexedDB.`);
  } catch (err) {
    console.warn('Anki Stream: failed to read remembered decks from IndexedDB.', err);
  }

  container.innerHTML = `
    <div class="space-y-6">
      <div>
        <h1 class="text-2xl font-semibold">Anki Stream</h1>
        <p class="mt-1 text-sm text-slate-400">Hands-free audio training from your Anki decks.</p>
      </div>

      ${
        savedDecks.length
          ? `<div class="space-y-2"><p class="text-sm text-slate-400">Recent decks</p>${savedDecks.map(recentDeckRow).join('')}</div>`
          : ''
      }

      ${
        isFileSystemAccessSupported
          ? `
        <button data-role="pick-file" class="w-full flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-900 px-6 py-10 text-center cursor-pointer hover:border-slate-500">
          <span class="text-sm text-slate-300">Select an <span class="font-mono">.apkg</span> file</span>
        </button>
      `
          : `
        <label class="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-900 px-6 py-10 text-center cursor-pointer hover:border-slate-500">
          <span class="text-sm text-slate-300">Select an <span class="font-mono">.apkg</span> file</span>
          <input type="file" accept=".apkg" class="hidden" data-role="file-input" />
        </label>
      `
      }

      <p data-role="status" class="text-sm text-slate-400"></p>
    </div>
  `;

  const status = container.querySelector('[data-role="status"]');

  async function handleFile(file, handle) {
    status.textContent = 'Reading deck…';
    try {
      const buffer = await file.arrayBuffer();
      const inspection = await inspectApkg(buffer);
      if (!inspection.models.length) {
        status.textContent = 'No simple front/back cards were found in this deck.';
        return;
      }
      status.textContent = '';
      if (handle) {
        const cardCount = inspection.models.reduce((sum, model) => sum + model.noteCount, 0);
        console.log('Anki Stream: attempting to remember this deck…', { deckHash: inspection.deckHash, handleName: handle.name });
        // Non-fatal if it fails — the session proceeds either way — but not
        // every browser that supports the file picker also supports storing
        // the handle in IndexedDB for later, so log it rather than swallow
        // it silently; a persistently failing (or silently hanging) save is
        // diagnosable this way.
        saveDeckHandle({ deckHash: inspection.deckHash, handle, name: inspection.deckName, cardCount })
          .then(() => console.log('Anki Stream: deck remembered successfully.'))
          .catch((err) => console.warn('Anki Stream: could not remember this deck for next time.', err));
      }
      onDeckInspected(inspection);
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : 'Failed to parse this deck.';
    }
  }

  if (isFileSystemAccessSupported) {
    container.querySelector('[data-role="pick-file"]').addEventListener('click', async () => {
      let handle;
      try {
        [handle] = await window.showOpenFilePicker(APKG_PICKER_OPTIONS);
      } catch (err) {
        if (err?.name !== 'AbortError') status.textContent = 'Failed to open the file picker.';
        return;
      }
      const file = await handle.getFile();
      await handleFile(file, handle);
    });
  } else {
    const input = container.querySelector('[data-role="file-input"]');
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (file) await handleFile(file, null);
    });
  }

  container.querySelectorAll('[data-role="open-recent"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('[data-deck-hash]');
      const deck = savedDecks.find((d) => d.deckHash === row.dataset.deckHash);
      status.textContent = 'Opening…';
      try {
        const permission = await deck.handle.requestPermission({ mode: 'read' });
        if (permission !== 'granted') {
          status.textContent = 'Permission to read this file was not granted.';
          return;
        }
        const file = await deck.handle.getFile();
        await handleFile(file, deck.handle);
      } catch {
        status.textContent = 'Could not reopen this file — it may have been moved, renamed, or deleted.';
      }
    });
  });

  container.querySelectorAll('[data-role="remove-recent"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('[data-deck-hash]');
      await removeSavedDeck(row.dataset.deckHash);
      row.remove();
    });
  });
}
