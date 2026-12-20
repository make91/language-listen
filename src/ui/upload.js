import { inspectApkg } from '../anki/parser.js';
import { isFileSystemAccessSupported, saveDeckHandle, listSavedDecks, removeSavedDeck } from '../anki/deckLibrary.js';
import { escapeHtml } from './escapeHtml.js';
import { isNative, NativePlayback, readDeckBytes } from '../native/playback.js';
import { adsAvailable } from '../ads/index.js';
import { renderCatalogue, closeCatalogue } from './catalogue.js';
import { loadDeckSession, loadDeckSessions, clearDeckSession } from '../session/deckSessions.js';
import { loadResumeCardIndex } from '../session/progress.js';

const APKG_PICKER_OPTIONS = {
  types: [{ description: 'Anki deck', accept: { 'application/octet-stream': ['.apkg'] } }],
};

// resumable: the deck has a saved session, so its row offers Resume beside Open.
function recentDeckRow(deck, resumable) {
  return `
    <div data-deck-hash="${deck.deckHash}" class="flex items-center justify-between gap-3 rounded-lg bg-slate-900 border border-slate-800 px-4 py-3">
      <div class="min-w-0">
        <p class="truncate font-medium">${escapeHtml(deck.name)}</p>
        <p class="text-xs text-slate-500">${deck.cardCount} card${deck.cardCount === 1 ? '' : 's'}</p>
      </div>
      <div class="flex gap-2 shrink-0">
        ${
          resumable
            ? `<button data-role="resume-recent" class="text-sm rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 font-medium">Resume</button>
        <button data-role="open-recent" class="text-sm rounded-lg border border-slate-700 px-3 py-1.5 hover:border-slate-500">Open</button>`
            : '<button data-role="open-recent" class="text-sm rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 font-medium">Open</button>'
        }
        <button data-role="remove-recent" class="text-sm rounded-lg border border-slate-700 px-3 py-1.5 hover:border-slate-500">Remove</button>
      </div>
    </div>
  `;
}

// A language code as its English name ("sv-SE" → "Swedish (Sweden)"), or '' when unknown.
function languageName(code) {
  if (!code) return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? '';
  } catch {
    return '';
  }
}

// The most recent session's one-tap card: its deck, language and where it left off.
function resumeCard(last, deck) {
  const cardCount = deck.cardCount ?? last.cardCount;
  const index = last.settings.order === 'sequential' ? loadResumeCardIndex(last.deckKey) : null;
  const where =
    typeof index === 'number' && index > 0 && index < cardCount
      ? `card ${index + 1} of ${cardCount}`
      : last.settings.order === 'random'
        ? 'random order'
        : 'from the start';
  const joined = [languageName(last.settings.targetLang), where].filter(Boolean).join(' · ');
  const details = joined.charAt(0).toUpperCase() + joined.slice(1);
  return `
    <button data-role="resume-last" class="w-full text-left rounded-xl bg-emerald-700 hover:bg-emerald-600 px-5 py-4">
      <span class="block text-xs uppercase tracking-wide text-emerald-200">Resume</span>
      <span class="block mt-1 truncate text-lg font-semibold">${escapeHtml(deck.name ?? last.deckName)}</span>
      <span class="block text-sm text-emerald-100">${escapeHtml(details)}</span>
    </button>
  `;
}

export async function renderUpload(container, options) {
  const { onDeckInspected: openDeck, onResume: resumeDeck, onOpenSettings: openSettings } = options;
  // Leaving this screen: the catalogue's listeners go with it.
  const onDeckInspected = (inspection) => {
    closeCatalogue();
    openDeck(inspection);
  };
  const onOpenSettings = () => {
    closeCatalogue();
    openSettings();
  };
  // In the Android app, Recent decks are the app's own stored copies (see
  // android/.../DeckStore.kt); in a browser, remembered file handles.
  let savedDecks = [];
  try {
    savedDecks = isNative
      ? (await NativePlayback.listDecks()).decks.map((d) => ({ deckHash: d.deckId, name: d.name, cardCount: d.cardCount, packId: d.packId }))
      : await listSavedDecks();
  } catch (err) {
    console.warn('Language Listen: failed to read remembered decks.', err);
  }
  const hasPickerButton = isNative || isFileSystemAccessSupported;
  // A session can be resumed only while its deck can still be opened without
  // a picker: one of the Recent decks, or on the website a ready-made deck,
  // fetched again from its address (the browser's cache usually answers). A
  // browser file opened without a handle cannot be reopened.
  const openable = (session) =>
    savedDecks.find((d) => d.deckHash === session.deckKey) ?? (!isNative && session.packUrl ? { name: session.deckName } : null);
  const sessions = resumeDeck ? loadDeckSessions().filter(openable) : [];
  const last = sessions[0] ?? null;
  const lastDeck = last && openable(last);
  const resumableKeys = new Set(sessions.map((s) => s.deckKey));

  container.innerHTML = `
    <div class="space-y-6">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h1 class="text-2xl font-semibold">Language Listen</h1>
          <p class="mt-1 text-sm text-slate-400">Learn a language by ear, hands-free: from a ready-made deck or your own.</p>
        </div>
        ${
          // The settings screen only holds the ad switches so far; without ads it would be empty.
          adsAvailable
            ? '<button data-role="open-settings" class="shrink-0 text-sm text-slate-400 underline hover:text-slate-200">Settings</button>'
            : ''
        }
      </div>

      ${lastDeck ? resumeCard(last, lastDeck) : ''}

      ${
        savedDecks.length
          ? `<div class="space-y-2"><p class="text-sm text-slate-400">Recent decks</p>${savedDecks.map((d) => recentDeckRow(d, resumableKeys.has(d.deckHash))).join('')}</div>`
          : ''
      }

      <div data-role="catalogue"></div>

      <p class="text-sm text-slate-400">Your own Anki deck</p>
      ${
        hasPickerButton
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

  container.querySelector('[data-role="open-settings"]')?.addEventListener('click', onOpenSettings);
  const status = container.querySelector('[data-role="status"]');

  // nativeDeckId: the app's stored copy this buffer was read from (Android only).
  // packId: a catalogue deck's id, remembered with it so updates can be offered.
  // beforeOpen: runs once the deck has parsed fine, before it opens (an update
  // removes the old version there, so a failed update keeps it).
  // then: where the parsed deck goes (the field mapping screen unless resuming).
  // packUrl: where a catalogue deck was downloaded from (website), so Resume can fetch it again.
  async function handleFile(file, handle, nativeDeckId, { packId = null, beforeOpen = null, packUrl = null, then = onDeckInspected } = {}) {
    status.textContent = 'Reading deck…';
    try {
      const buffer = nativeDeckId ? await readDeckBytes(nativeDeckId) : await file.arrayBuffer();
      const inspection = await inspectApkg(buffer);
      if (!inspection.models.length) {
        status.textContent = 'No simple front/back cards were found in this deck.';
        return;
      }
      status.textContent = '';
      if (packUrl) inspection.packUrl = packUrl;
      if (beforeOpen) {
        await beforeOpen().catch((err) => console.warn('Language Listen: could not replace the older version.', err));
      }
      if (nativeDeckId) {
        inspection.deckId = nativeDeckId;
        const cardCount = inspection.models.reduce((sum, model) => sum + model.noteCount, 0);
        const remembered = { deckId: nativeDeckId, name: inspection.deckName, cardCount };
        if (packId) remembered.packId = packId;
        NativePlayback.rememberDeck(remembered).catch((err) =>
          console.warn('Language Listen: could not remember this deck for next time.', err)
        );
      }
      if (handle) {
        const cardCount = inspection.models.reduce((sum, model) => sum + model.noteCount, 0);
        // Non-fatal if it fails — the session proceeds either way regardless.
        saveDeckHandle({ deckHash: inspection.deckHash, handle, name: inspection.deckName, cardCount }).catch((err) =>
          console.warn('Language Listen: could not remember this deck for next time.', err)
        );
      }
      then(inspection);
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : 'Failed to parse this deck.';
    }
  }

  if (isNative) {
    container.querySelector('[data-role="pick-file"]').addEventListener('click', async () => {
      let deckId;
      try {
        status.textContent = 'Copying deck…';
        ({ deckId } = await NativePlayback.importDeck());
      } catch (err) {
        status.textContent = err?.code === 'CANCELLED' ? '' : 'Could not read the chosen file.';
        return;
      }
      await handleFile(null, null, deckId);
    });
  } else if (isFileSystemAccessSupported) {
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

  async function openRecent(deck, then = onDeckInspected) {
    status.textContent = 'Opening…';
    if (isNative) {
      await handleFile(null, null, deck.deckHash, { then });
      return;
    }
    try {
      const permission = await deck.handle.requestPermission({ mode: 'read' });
      if (permission !== 'granted') {
        status.textContent = 'Permission to read this file was not granted.';
        return;
      }
      const file = await deck.handle.getFile();
      await handleFile(file, deck.handle, null, { then });
    } catch {
      status.textContent = 'Could not reopen this file — it may have been moved, renamed, or deleted.';
    }
  }

  container.querySelectorAll('[data-role="open-recent"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = btn.closest('[data-deck-hash]');
      openRecent(savedDecks.find((d) => d.deckHash === row.dataset.deckHash));
    });
  });

  // Straight to the player with the deck's own last mapping and settings.
  // packUrl: a ready-made deck's current address on the website (the
  // catalogue's, which beats the one saved with the session).
  async function resume(deckKey, packUrl = null) {
    const session = loadDeckSession(deckKey);
    if (!session) return;
    const then = (inspection) => {
      closeCatalogue();
      resumeDeck(inspection, session);
    };
    const deck = savedDecks.find((d) => d.deckHash === deckKey);
    if (deck) {
      openRecent(deck, then);
      return;
    }
    const url = packUrl ?? session.packUrl;
    if (isNative || !url) return;
    status.textContent = 'Opening…';
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      await handleFile(await response.blob(), null, null, { packUrl: url, then });
    } catch {
      status.textContent = 'Could not download this deck. Check the connection and try again.';
    }
  }

  container.querySelector('[data-role="resume-last"]')?.addEventListener('click', () => resume(last.deckKey));

  container.querySelectorAll('[data-role="resume-recent"]').forEach((btn) => {
    btn.addEventListener('click', () => resume(btn.closest('[data-deck-hash]').dataset.deckHash));
  });

  container.querySelectorAll('[data-role="remove-recent"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('[data-deck-hash]');
      if (isNative) await NativePlayback.removeDeck({ deckId: row.dataset.deckHash });
      else await removeSavedDeck(row.dataset.deckHash);
      clearDeckSession(row.dataset.deckHash);
      // Drawn again, so a removed catalogue deck offers Download again.
      renderUpload(container, options);
    });
  });

  renderCatalogue(container.querySelector('[data-role="catalogue"]'), {
    localDecks: isNative ? savedDecks : [],
    // On the website a ready-made deck is in no Recent list, so its own row offers Resume.
    resumable: isNative ? new Set() : resumableKeys,
    resumePack: (pack) => resume(pack.sha256, pack.url),
    openNative: (deckId, opts) => {
      status.textContent = 'Opening…';
      handleFile(null, null, deckId, opts);
    },
    openBytes: (blob, packUrl) => handleFile(blob, null, null, { packUrl }),
  });
}
