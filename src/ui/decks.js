// Decks: the home screen. People open the app to start or continue listening,
// so Resume (or Now playing, while a session runs) is docked at the bottom in
// thumb reach and goes straight to playing. Above it: your decks, more
// languages from the catalogue (DECK-CATALOGUE.md) and your own .apkg file.
// With no decks yet the screen is the language picker. A downloaded catalogue
// deck is listed once, under your decks.
import { App } from '@capacitor/app';
import { inspectApkg } from '../anki/parser.js';
import { isFileSystemAccessSupported, saveDeckHandle, listSavedDecks, removeSavedDeck } from '../anki/deckLibrary.js';
import { escapeHtml } from './escapeHtml.js';
import { SEP } from './sep.js';
import { icon } from './icons.js';
import { openSheet, sheetsPresented } from './sheet.js';
import { openCheckSound } from './checkSound.js';
import { openDeckFileHelp } from './deckFileHelp.js';
import { tileText, tileHtml, languageLabel } from './tile.js';
import { isNative, NativePlayback, readDeckBytes } from '../native/playback.js';
import { getVoiceAvailability, onLanguagesChanged } from '../audio/voices.js';
import { loadDeckSessions, clearDeckSession, moveDeckSession } from '../session/deckSessions.js';
import { loadResumeCardIndex, saveResumeCardIndex, clearResumeCardIndex, clearDeckPositions } from '../session/progress.js';
import { resumeKey } from '../session/shuffle.js';
import { loadCachedIndex, fetchIndex, describePacks, formatSize, languageName, cachedIndexIsFresh, catalogueShown, CATALOGUE_SHOWN_EVENT } from '../catalogue/catalogue.js';
import { showWorking, showProblem, hideBusy, holdTaps } from './busy.js';
import { attributionHtml } from './attribution.js';

const NOT_A_DECK = 'That file isn\'t an Anki deck. Language Listen opens Anki deck files (.apkg).';

const APKG_PICKER_OPTIONS = {
  types: [{ description: 'Anki deck', accept: { 'application/octet-stream': ['.apkg'] } }],
};

// Only one Decks screen is alive at a time; a new render drops the old one's listeners.
let teardown = null;
export function closeDecks() {
  teardown?.();
}

// Android may stop the app while the file picker is open, when the phone is
// short of memory. The pick still lands: the app starts again, the native side
// copies the deck, and the result comes as App's appRestoredResult event,
// because the page whose importDeck() was waiting for it is gone. Kept here
// until a Decks screen takes it (Capacitor holds the event until a listener).
let restoredPick = null; // { deckId } or { error }
let takeRestoredPick = null;
// Asked for when a deck arrives with no Decks screen to take it: main.js shows one.
export const DECKS_WANTED_EVENT = 'language-listen:decks-wanted';
function arrived(pick) {
  restoredPick = pick;
  if (takeRestoredPick) takeRestoredPick();
  else window.dispatchEvent(new Event(DECKS_WANTED_EVENT));
}
if (isNative) {
  App.addListener('appRestoredResult', (event) => {
    if (event.pluginId !== 'NativePlayback' || event.methodName !== 'importDeck') return;
    arrived(event.success ? { deckId: event.data?.deckId } : { error: event.error });
  });
  // A deck file opened from another app (a file manager, a download, an attachment): already copied in by the
  // native side, it opens as if picked here.
  NativePlayback.addListener('deckOpened', (event) => {
    arrived(event.deckId ? { deckId: event.deckId } : { error: { code: event.code, message: event.error } });
  });
}

// Where a saved session continues: "card 241" in order, "shuffled · card 12" shuffled.
function whereText(record, cardCount) {
  const key = resumeKey(record.deckKey, record.settings);
  const index = loadResumeCardIndex(key);
  const card = typeof index === 'number' && index > 0 && index < (cardCount ?? Infinity) ? `card ${index + 1}` : 'from the start';
  return record.settings.order === 'random' ? `shuffled${SEP}${card}` : card;
}

function cardsText(n) {
  return typeof n === 'number' ? `${n.toLocaleString('en-US')} card${n === 1 ? '' : 's'}` : '';
}

// options:
//   active: {session, deck} while a session runs (Now playing), else null.
//   onOpen(inspection, {known}): a deck to play for the first time; known: a
//     catalogue deck, whose layout is known (no Card layout).
//   onResume(inspection, record): straight to Listen with the deck's own settings.
//   onListen(): back to the running session.
//   onLayout(inspection, overrides): your own deck's card layout, changed from
//     its menu (Card layout has saved it already).
//   onSettings(): the Settings sheet.
//   onCollapse(): set when the decks are a column beside Listen (layout.js):
//     a button hides the column, and there is no Now playing dock, since
//     Listen is right beside them.
export async function renderDecks(container, options) {
  teardown?.();
  const { active, onOpen, onResume, onListen, onSettings, onLayout, onCollapse = null } = options;
  let alive = true;
  const stops = [];
  teardown = () => {
    alive = false;
    stops.forEach((stop) => stop());
    teardown = null;
  };

  // In the Android app, your decks are the app's own stored copies (see
  // android/.../DeckStore.kt); in a browser, remembered file handles.
  let savedDecks = [];
  try {
    savedDecks = isNative
      ? (await NativePlayback.listDecks()).decks.map((d) => ({ deckHash: d.deckId, name: d.name, cardCount: d.cardCount, packId: d.packId }))
      : await listSavedDecks();
  } catch (err) {
    console.warn('Language Listen: failed to read remembered decks.', err);
  }
  if (!alive) return;

  let index = loadCachedIndex();
  let availability = { ready: [], installable: [] };
  let voicesKnown = false;
  let fetchState = 'loading'; // 'loading' | 'ok' | 'failed'
  let status = '';

  // A session can be resumed only while its deck can still be opened without
  // a picker: one of your stored decks, or on the website a ready-made deck,
  // fetched again from its address (the browser's cache usually answers).
  const openable = (record) =>
    savedDecks.find((d) => d.deckHash === record.deckKey) ?? (!isNative && record.packUrl ? { deckHash: record.deckKey, name: record.deckName, cardCount: record.cardCount, packUrl: record.packUrl } : null);

  function model() {
    const sessions = loadDeckSessions().filter(openable);
    const sessionFor = (key) => sessions.find((s) => s.deckKey === key) ?? null;
    const packs = index ? describePacks(index.packs, availability, isNative ? savedDecks.map((d) => ({ deckId: d.deckHash, packId: d.packId ?? null })) : []) : [];
    const shownPacks = voicesKnown ? packs : packs.map((p) => ({ ...p, voice: 'ready' }));
    const packFor = (deck) => shownPacks.find((p) => p.id === deck.packId || p.sha256 === deck.deckHash) ?? null;
    // Your decks: stored ones, plus (website) ready-made decks you have played.
    const mine = [...savedDecks];
    if (!isNative) {
      for (const s of sessions) if (s.packUrl && !mine.some((d) => d.deckHash === s.deckKey)) mine.push(openable(s));
    }
    const yours = mine.map((deck) => {
      const record = sessionFor(deck.deckHash);
      const pack = packFor(deck);
      const lang = record?.settings.targetLang ?? pack?.lang ?? '';
      return { deck, record, pack, lang };
    });
    const mineKeys = new Set(mine.map((d) => d.deckHash));
    const more = shownPacks.filter((p) => (isNative ? p.local === 'none' : !mineKeys.has(p.sha256)));
    return { sessions, yours, more, last: sessions[0] ?? null };
  }

  function deckRow({ deck, record, pack, lang }) {
    const sub = [lang ? languageName(lang) : '', record ? whereText(record, deck.cardCount) : cardsText(deck.cardCount)].filter(Boolean).join(SEP);
    const playing = active && active.deck.key === deck.deckHash;
    return `
      <div class="flex items-center gap-2" data-deck="${escapeHtml(deck.deckHash)}">
        <button data-role="play-deck" class="row flex-1 min-w-0">
          ${tileHtml(tileText(lang, deck.name), playing)}
          <span class="min-w-0 flex-1">
            <span class="block font-semibold break-words">${escapeHtml(deck.name)}</span>
            <span class="block text-sm muted truncate">${escapeHtml(playing ? 'Playing now' : sub)}${pack?.local === 'outdated' ? `${SEP}<b class="text-ink">update ready</b>` : ''}</span>
          </span>
          ${icon('play', 'w-6 h-6 shrink-0')}
        </button>
        <button data-role="deck-more" class="icon-btn shrink-0" aria-label="More for ${escapeHtml(deck.name)}">${icon('more', 'w-6 h-6')}</button>
      </div>`;
  }

  function packRow(pack) {
    const own = languageLabel(pack.lang) || pack.name;
    const parts = [pack.cards ? `${pack.cards.toLocaleString('en-US')} sentences` : ''];
    if (isNative && pack.bytes) parts.push(formatSize(pack.bytes));
    if (pack.voice !== 'ready') parts.push(isNative ? 'voice to add' : 'no voice in this browser');
    return `
      <button data-role="pack" data-pack="${escapeHtml(pack.id)}" class="row">
        ${tileHtml(tileText(pack.lang, pack.name))}
        <span class="min-w-0 flex-1">
          <span class="block font-semibold break-words">${escapeHtml(own)}</span>
          <span class="block text-sm muted truncate">${escapeHtml(parts.filter(Boolean).join(SEP))}</span>
        </span>
        ${icon('chevron', 'w-6 h-6 shrink-0')}
      </button>`;
  }

  // Your own Anki deck: as much the point of the app as the ready-made ones, so it comes first, above both lists.
  // An action rather than a deck, it stays above the search field that will filter those lists.
  function fileRow() {
    const inner = `
      <span class="tile tile-pet" aria-hidden="true">${icon('file', 'w-6 h-6')}</span>
      <span class="min-w-0 flex-1">
        <span class="block font-semibold">Open your own Anki deck</span>
        <span class="block text-sm muted">An Anki deck file (.apkg)</span>
      </span>
      ${icon('chevron', 'w-6 h-6 shrink-0')}`;
    const help = `<button data-role="file-help" class="flex items-center gap-2 min-h-12 -mt-1 px-1 text-sm font-semibold text-pet">${icon('help', 'w-5 h-5 shrink-0')}How do I get an Anki deck file?</button>`;
    if (isNative || isFileSystemAccessSupported) return `<div><button data-role="pick-file" class="row row-own">${inner}</button>${help}</div>`;
    return `<div><label class="row row-own cursor-pointer">${inner}<input type="file" accept=".apkg" class="hidden" data-role="file-input" /></label>${help}</div>`;
  }

  function dock(m) {
    if (active) {
      const p = active.session.currentProgress();
      const paused = p.status === 'paused';
      return `
        <div class="flex items-center gap-3 rounded-2xl bg-ink text-bg p-3">
          <button data-role="now-playing" class="flex items-center gap-3 min-w-0 flex-1 text-left">
            ${tileHtml(active.deck.tile, true)}
            <span class="min-w-0">
              <span class="block text-xs opacity-80 truncate">${paused ? 'Paused' : 'Now playing'}${SEP}${escapeHtml(active.deck.name)}</span>
              <span class="block card-text font-semibold truncate">${escapeHtml(p.promptText || active.deck.name)}</span>
            </span>
          </button>
          <button data-role="now-toggle" class="grid place-items-center w-12 h-12 rounded-full bg-sig text-onsig shrink-0" aria-label="${paused ? 'Resume' : 'Pause'}">${icon(paused ? 'play' : 'pause', 'w-7 h-7')}</button>
        </div>`;
    }
    const last = m.last;
    if (!last) return '';
    const deck = openable(last);
    const lang = last.settings.targetLang;
    const sub = [languageName(lang ?? ''), whereText(last, deck.cardCount ?? last.cardCount)].filter(Boolean).join(SEP);
    return `
      <button data-role="resume-last" class="w-full flex items-center gap-3 rounded-2xl bg-pet text-onpet p-3 text-left">
        ${tileHtml(tileText(lang, deck.name ?? last.deckName), true)}
        <span class="min-w-0 flex-1">
          <span class="block text-xs opacity-85">Resume</span>
          <span class="block font-display text-lg truncate">${escapeHtml(deck.name ?? last.deckName)}</span>
          <span class="block text-sm opacity-90 truncate">${escapeHtml(sub)}</span>
        </span>
        <span class="grid place-items-center w-14 h-14 rounded-full bg-sig text-onsig shrink-0">${icon('play', 'w-8 h-8')}</span>
      </button>`;
  }

  function render() {
    if (!alive || !container.isConnected) return;
    const m = model();
    const firstRun = !m.yours.length;
    const showCatalogue = catalogueShown();
    let note = '';
    if (!index && fetchState === 'loading') note = 'Loading the list of languages…';
    else if (!index && fetchState === 'failed') note = 'Connect to the internet to see the ready-made decks.';
    const dockHtml = onCollapse ? '' : dock(m);
    container.innerHTML = `
      <div class="space-y-6 ${dockHtml ? 'pb-36' : 'pb-6'}">
        <div class="flex items-center justify-between gap-3 pt-1">
          <h1 class="font-display text-xl">Language Listen</h1>
          <span class="flex gap-2">
            <button data-role="settings" class="icon-btn" aria-label="Settings">${icon('gear', 'w-6 h-6')}</button>
            ${onCollapse ? `<button data-role="collapse" class="icon-btn" aria-label="Hide decks" aria-expanded="true">${icon('chevron', 'w-6 h-6 rotate-180')}</button>` : ''}
          </span>
        </div>

        ${
          firstRun
            ? `<div>
                <h2 class="font-display text-[28px] leading-tight">What do you want to hear?</h2>
                <p class="mt-2 muted">${showCatalogue ? 'Pick a language, or open an Anki deck of your own.' : 'Open an Anki deck of your own.'} Cards play one after another, front then back, so you can put the phone away.</p>
              </div>
              ${fileRow()}`
            : `${fileRow()}
              <section class="space-y-2">
                <h2 class="label">Your decks</h2>
                ${m.yours.map(deckRow).join('')}
              </section>`
        }

        ${
          showCatalogue
            ? `<section class="space-y-2">
                <h2 class="label">${firstRun ? 'Ready-made languages' : 'More languages'}</h2>
                ${note ? `<p class="text-sm muted">${note}</p>` : ''}
                ${m.more.map(packRow).join('')}
              </section>`
            : ''
        }

        <p data-role="status" class="text-sm font-semibold" role="status">${escapeHtml(status)}</p>
      </div>
      ${
        dockHtml
          ? `<div class="fixed bottom-0 left-0 right-0 z-20 bg-bg/95 backdrop-blur border-t border-line pb-[var(--safe-bottom)]">
              <div class="mx-auto max-w-lg px-4 py-3">${dockHtml}</div>
            </div>`
          : ''
      }
    `;
    bind(m);
  }

  // working: a step under way, shown with a spinner (busy.js); otherwise the
  // text is a problem to read, or '' when all is well.
  function setStatus(text, { working = false } = {}) {
    status = working ? '' : text;
    const el = container.querySelector('[data-role="status"]');
    if (el) el.textContent = status;
    if (working) showWorking(text);
    else if (text) showProblem(text);
    else hideBusy();
  }

  // ---- opening decks ----

  // How long taps stay held after what a deck opened into has appeared.
  const TAP_GRACE_MS = 350;

  // nativeDeckId: the app's stored copy this buffer was read from (Android only).
  // packId: a catalogue deck's id, remembered with it so updates can be offered.
  // beforeOpen: runs once the deck has parsed fine, before it opens (an update
  // removes the old version there, so a failed update keeps it).
  // packUrl: where a catalogue deck was downloaded from (website), so Resume can fetch it again.
  // then(inspection): where the parsed deck goes.
  async function readDeck(file, handle, nativeDeckId, { packId = null, beforeOpen = null, packUrl = null, then }) {
    setStatus('Reading the deck…', { working: true });
    try {
      const buffer = nativeDeckId ? await readDeckBytes(nativeDeckId) : await file.arrayBuffer();
      const inspection = await inspectApkg(buffer);
      if (!inspection.models.length) {
        setStatus('No simple front/back cards were found in this deck.');
        return;
      }
      holdTaps();
      if (packUrl) inspection.packUrl = packUrl;
      if (packId) inspection.packId = packId;
      if (beforeOpen) {
        await beforeOpen().catch((err) => console.warn('Language Listen: could not replace the older version.', err));
      }
      const cardCount = inspection.models.reduce((sum, model) => sum + model.noteCount, 0);
      if (nativeDeckId) {
        inspection.deckId = nativeDeckId;
        const remembered = { deckId: nativeDeckId, name: inspection.deckName, cardCount };
        if (packId) remembered.packId = packId;
        NativePlayback.rememberDeck(remembered).catch((err) => console.warn('Language Listen: could not remember this deck for next time.', err));
      }
      if (handle) {
        // Non-fatal if it fails — the session proceeds either way.
        saveDeckHandle({ deckHash: inspection.deckHash, handle, name: inspection.deckName, cardCount }).catch((err) =>
          console.warn('Language Listen: could not remember this deck for next time.', err)
        );
      }
      teardown?.();
      await then(inspection);
      // A sheet it opened takes taps only once it has slid in, and a moment
      // longer: someone tapping away while the deck loaded would otherwise hit
      // the sheet's own button where the page's was (Save over Resume).
      await sheetsPresented();
      await new Promise((resolve) => setTimeout(resolve, TAP_GRACE_MS));
      hideBusy();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Failed to parse this deck.');
    }
  }

  async function openStored(deck, then) {
    setStatus('Opening the deck…', { working: true });
    if (isNative) {
      await readDeck(null, null, deck.deckHash, { packId: deck.packId ?? null, then });
      return;
    }
    if (deck.packUrl) {
      await fetchPack(deck.packUrl, then);
      return;
    }
    try {
      const permission = await deck.handle.requestPermission({ mode: 'read' });
      if (permission !== 'granted') {
        setStatus('Permission to read this file was not granted.');
        return;
      }
      const file = await deck.handle.getFile();
      await readDeck(file, deck.handle, null, { then });
    } catch {
      setStatus('Could not reopen this file. It may have been moved, renamed, or deleted.');
    }
  }

  // The website keeps no copy: it fetches the deck each time, and the
  // browser's cache usually answers (the file name carries the hash).
  async function fetchPack(url, then) {
    setStatus('Opening the deck…', { working: true });
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      await readDeck(await response.blob(), null, null, { packUrl: url, then });
    } catch {
      setStatus('Could not download this deck. Check the connection and try again.');
    }
  }

  // One tap: resume with the deck's own settings, or open it fresh.
  function play(entry) {
    const { deck, record, pack } = entry;
    if (record) {
      openStored(deck, (inspection) => onResume(inspection, record));
      return;
    }
    const known = Boolean(pack || deck.packId || deck.packUrl);
    openStored(deck, (inspection) => onOpen(inspection, { known }));
  }

  // ---- the catalogue ----

  // replaces: the deck id of the older version, for an update; its saved
  // session and place (in order or in its shuffle) move to the new copy.
  // Resolves once the deck has opened, or failed to (see the status line).
  async function download(pack, replaces = null) {
    const { deckId } = await NativePlayback.downloadPack({ url: pack.url, sha256: pack.sha256 });
    const record = replaces ? loadDeckSessions().find((s) => s.deckKey === replaces) : null;
    await readDeck(null, null, deckId, {
      packId: pack.id,
      // Runs once the new copy has opened fine, so a failed update keeps the old deck.
      beforeOpen: replaces
        ? async () => {
            const from = resumeKey(replaces, record?.settings ?? {});
            const to = resumeKey(deckId, record?.settings ?? {});
            const position = loadResumeCardIndex(from);
            if (position !== null) saveResumeCardIndex(to, position);
            clearResumeCardIndex(from);
            moveDeckSession(replaces, deckId);
            await NativePlayback.moveResumePosition({ from, to });
            await NativePlayback.removeDeck({ deckId: replaces });
          }
        : null,
      then: (inspection) => {
        const moved = replaces ? loadDeckSessions().find((s) => s.deckKey === deckId) : null;
        if (moved) onResume(inspection, moved);
        else onOpen(inspection, { known: true });
      },
    });
  }

  function openLanguage(pack) {
    openSheet(
      (body, close) => {
        let busy = false;
        let error = '';
        const language = languageName(pack.lang);
        function draw() {
          const voiceBlock =
            pack.voice === 'ready'
              ? ''
              : `<div class="flex gap-3 rounded-xl border-2 border-dashed border-line p-3">
                  ${icon('speaker', 'w-6 h-6 shrink-0')}
                  <div class="space-y-2">
                    <p class="font-semibold">${isNative ? `This phone has no ${escapeHtml(language)} voice yet` : `This browser has no ${escapeHtml(language)} voice`}</p>
                    <p class="text-sm muted">${
                      !isNative
                        ? 'Chrome and Edge usually have one.'
                        : pack.voice === 'installable'
                          ? `Adding it takes a minute in Android's settings: download ${escapeHtml(language)} there, then come back.`
                          : `Your speech engine has no ${escapeHtml(language)} voice. Google's Speech Services has many languages: install it from Play, then choose it under Text-to-speech output in Android's settings.`
                    }</p>
                    ${isNative ? `<button data-role="add-voice" class="btn btn-o btn-sm">${pack.voice === 'installable' ? `Add the ${escapeHtml(language)} voice` : 'Voice settings'}</button>` : ''}
                  </div>
                </div>`;
          body.innerHTML = `
            <div class="space-y-4">
              <div class="flex items-start gap-3">
                ${tileHtml(tileText(pack.lang, pack.name), false, 'w-14 h-14 text-xl')}
                <div class="min-w-0 flex-1">
                  <h2 class="font-display text-2xl leading-tight">${escapeHtml(languageLabel(pack.lang) || pack.name)}</h2>
                  ${pack.description ? `<p class="text-sm muted">${escapeHtml(pack.description)}</p>` : ''}
                </div>
                <button data-role="close" class="icon-btn shrink-0" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
              </div>
              <p class="text-sm muted">${pack.cards ? `${pack.cards.toLocaleString('en-US')} sentences, each with its English translation. ` : ''}${isNative ? 'Downloads once, then plays offline.' : ''}</p>
              ${voiceBlock}
              ${error ? `<p class="text-sm font-semibold text-err" role="alert">${escapeHtml(error)}</p>` : ''}
              <button data-role="get" class="btn w-full" ${busy ? 'disabled' : ''}>${
                busy ? 'Downloading…' : isNative ? `${icon('download', 'w-5 h-5')}Download${pack.bytes ? `${SEP}${formatSize(pack.bytes)}` : ''}` : `${icon('play', 'w-5 h-5')}Start listening`
              }</button>
              ${index?.attribution ? `<p class="text-xs muted">${attributionHtml(index.attribution, index.license)}</p>` : ''}
            </div>`;
          body.querySelector('[data-role="close"]').addEventListener('click', close);
          body.querySelector('[data-role="add-voice"]')?.addEventListener('click', () =>
            NativePlayback.installVoice().catch(() => {
              error = "Open Android's Settings and search for Text-to-speech to add a voice.";
              draw();
            })
          );
          body.querySelector('[data-role="get"]').addEventListener('click', async () => {
            if (!isNative) {
              close();
              fetchPack(pack.url, (inspection) => onOpen(inspection, { known: true }));
              return;
            }
            busy = true;
            error = '';
            draw();
            try {
              await download(pack);
              close();
            } catch {
              busy = false;
              error = `Could not download ${pack.name}. Check the connection and try again.`;
              draw();
            }
          });
        }
        draw();
      },
      { label: pack.name }
    );
  }

  // What Remove takes away, said before it does: it can't be undone.
  function removeText({ deck, pack, record }) {
    // The place only when there is one: "from the start" is nothing to lose.
    const where = record ? whereText(record, deck.cardCount) : '';
    const place = where && !where.endsWith('from the start') ? `your place (${where})` : '';
    const list = (items) => {
      const shown = items.filter(Boolean);
      return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
    };
    if (isNative) return `Deletes it from this phone, with ${list([place, 'its settings'])}.${pack || deck.packId ? ' You can download it again.' : ''}`;
    if (deck.packUrl) return `Forgets ${list([place, 'its settings'])}. You can start it again from the languages.`;
    return `Forgets ${list(['the file', place, 'its settings'])}. The file itself stays where it is.`;
  }

  function openDeckMenu(entry) {
    const { deck, pack } = entry;
    // A ready-made deck's layout is known; only your own decks have one to change.
    const own = !pack && !deck.packId && !deck.packUrl;
    // The session playing it would only save its place again.
    const playingThis = Boolean(active && active.deck.key === deck.deckHash);
    openSheet(
      (body, close) => {
        body.innerHTML = `
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-3">
              <h2 class="min-w-0 font-display text-xl break-words">${escapeHtml(deck.name)}</h2>
              <button data-role="close" class="icon-btn shrink-0" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
            </div>
            ${
              isNative && pack?.local === 'outdated'
                ? `<button data-role="update" class="btn w-full">${icon('download', 'w-5 h-5')}Update to the new version${pack.bytes ? `${SEP}${formatSize(pack.bytes)}` : ''}</button>
                   <p class="text-sm muted">Your place is kept.</p>`
                : ''
            }
            ${
              own
                ? `<button data-role="layout" class="row w-full text-left">
                    <span class="flex-1"><span class="block font-semibold">Card layout</span><span class="block text-sm muted">Which field is spoken first, second, or only shown</span></span>
                    <span aria-hidden="true">›</span>
                  </button>`
                : ''
            }
            ${
              playingThis
                ? '<p class="text-sm muted">It is playing now. End the session to remove it.</p>'
                : `<button data-role="remove" class="btn btn-o w-full">Remove${isNative ? ' from this phone' : ''}</button>`
            }
            <div data-role="confirm-remove" class="hidden space-y-3 rounded-xl border-2 border-err p-4" role="group" aria-labelledby="confirm-remove-title">
              <p id="confirm-remove-title" class="font-semibold">Remove this deck?</p>
              <p class="text-sm">${escapeHtml(removeText(entry))}</p>
              <div class="flex gap-2">
                <button data-role="cancel-remove" class="btn btn-o flex-1">Cancel</button>
                <button data-role="really-remove" class="btn btn-danger flex-1">Remove</button>
              </div>
            </div>
            <p data-role="menu-error" class="text-sm font-semibold text-err"></p>
          </div>`;
        body.querySelector('[data-role="close"]').addEventListener('click', close);
        body.querySelector('[data-role="layout"]')?.addEventListener('click', () => {
          close();
          openStored(deck, (inspection) => {
            openCheckSound(inspection, { confirmLabel: 'Save', onConfirm: (overrides) => onLayout?.(inspection, overrides) });
          });
        });
        body.querySelector('[data-role="update"]')?.addEventListener('click', async (event) => {
          event.currentTarget.disabled = true;
          event.currentTarget.textContent = 'Downloading…';
          try {
            await download(pack, deck.deckHash);
            close();
          } catch {
            body.querySelector('[data-role="menu-error"]').textContent = 'Could not download the update. Check the connection and try again.';
          }
        });
        // Remove asks first, in place: the button gives way to what it would remove, with Cancel beside it.
        const removeBtn = body.querySelector('[data-role="remove"]');
        const confirmBox = body.querySelector('[data-role="confirm-remove"]');
        const showConfirm = (on) => {
          removeBtn?.classList.toggle('hidden', on);
          confirmBox.classList.toggle('hidden', !on);
          body.querySelector(on ? '[data-role="cancel-remove"]' : '[data-role="remove"]').focus();
        };
        removeBtn?.addEventListener('click', () => showConfirm(true));
        body.querySelector('[data-role="cancel-remove"]').addEventListener('click', () => showConfirm(false));
        body.querySelector('[data-role="really-remove"]').addEventListener('click', async () => {
          if (isNative) await NativePlayback.removeDeck({ deckId: deck.deckHash });
          else if (!deck.packUrl) await removeSavedDeck(deck.deckHash);
          clearDeckSession(deck.deckHash);
          clearDeckPositions(deck.deckHash);
          close();
          renderDecks(container, options);
        });
      },
      { label: deck.name }
    );
  }

  function bind(m) {
    const $ = (role) => container.querySelector(`[data-role="${role}"]`);
    $('settings').addEventListener('click', onSettings);
    $('collapse')?.addEventListener('click', onCollapse);
    $('file-help').addEventListener('click', openDeckFileHelp);
    container.querySelectorAll('[data-deck]').forEach((rowEl) => {
      const entry = m.yours.find((e) => e.deck.deckHash === rowEl.dataset.deck);
      rowEl.querySelector('[data-role="play-deck"]').addEventListener('click', () => {
        if (active && active.deck.key === entry.deck.deckHash) onListen();
        else play(entry);
      });
      rowEl.querySelector('[data-role="deck-more"]').addEventListener('click', () => openDeckMenu(entry));
    });
    container.querySelectorAll('[data-role="pack"]').forEach((btn) => {
      btn.addEventListener('click', () => openLanguage(m.more.find((p) => p.id === btn.dataset.pack)));
    });
    $('resume-last')?.addEventListener('click', () => {
      const entry = m.yours.find((e) => e.deck.deckHash === m.last.deckKey);
      if (entry) play(entry);
    });
    $('now-playing')?.addEventListener('click', onListen);
    $('now-toggle')?.addEventListener('click', () => {
      const s = active.session;
      if (s.status === 'paused') s.resume();
      else s.pause();
    });

    if (isNative) {
      $('pick-file').addEventListener('click', async () => {
        let deckId;
        try {
          setStatus('Copying the deck…', { working: true });
          ({ deckId } = await NativePlayback.importDeck());
        } catch (err) {
          setStatus(err?.code === 'CANCELLED' ? '' : err?.code === 'NOT_A_DECK' ? NOT_A_DECK : 'Could not read the chosen file.');
          return;
        }
        await readDeck(null, null, deckId, { then: (inspection) => onOpen(inspection, { known: false }) });
      });
    } else if (isFileSystemAccessSupported) {
      $('pick-file').addEventListener('click', async () => {
        let handle;
        try {
          [handle] = await window.showOpenFilePicker(APKG_PICKER_OPTIONS);
        } catch (err) {
          if (err?.name !== 'AbortError') setStatus('Failed to open the file picker.');
          return;
        }
        const file = await handle.getFile();
        await readDeck(file, handle, null, { then: (inspection) => onOpen(inspection, { known: false }) });
      });
    } else {
      const input = $('file-input');
      input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (file) await readDeck(file, null, null, { then: (inspection) => onOpen(inspection, { known: false }) });
      });
    }
  }

  // Now playing follows the session.
  if (active) {
    const onProgress = () => {
      const dockEl = container.querySelector('[data-role="now-playing"]');
      if (!dockEl) return;
      const p = active.session.currentProgress();
      if (p.status === 'stopped' || p.status === 'finished') return;
      const paused = p.status === 'paused';
      dockEl.querySelector('.card-text').textContent = p.promptText || active.deck.name;
      dockEl.querySelector('.text-xs').textContent = `${paused ? 'Paused' : 'Now playing'}${SEP}${active.deck.name}`;
      const toggle = container.querySelector('[data-role="now-toggle"]');
      toggle.innerHTML = icon(paused ? 'play' : 'pause', 'w-7 h-7');
      toggle.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
    };
    active.session.addEventListener('progress', onProgress);
    stops.push(() => active.session.removeEventListener('progress', onProgress));
  }

  async function refreshVoices() {
    availability = await getVoiceAvailability();
    voicesKnown = true;
    render();
  }

  // A failed fetch (no connection at the moment) is retried a few times, and
  // again whenever the app comes back to the front or the browser goes online,
  // so turning the network on is enough to see the current list.
  let retry = null;
  let attempts = 0;
  // At most once an hour (a saved list younger than that is used as it is),
  // and never while the ready-made languages are hidden in Settings.
  function loadIndex() {
    clearTimeout(retry);
    if (!catalogueShown()) return;
    if (index && cachedIndexIsFresh()) {
      fetchState = 'ok';
      return;
    }
    fetchIndex()
      .then((fresh) => {
        index = fresh;
        fetchState = 'ok';
      })
      .catch((err) => {
        console.warn('Language Listen: could not fetch the deck list.', err);
        if (fetchState !== 'ok') fetchState = 'failed';
        if (alive && ++attempts < 4) retry = setTimeout(loadIndex, 5000 * attempts);
      })
      .finally(render);
  }
  stops.push(() => clearTimeout(retry));

  render();
  refreshVoices();
  loadIndex();

  const onOnline = () => {
    attempts = 0;
    loadIndex();
  };
  if (isNative) {
    // Back from the voice settings: the new voice should show without a restart.
    const handle = App.addListener('resume', () => {
      refreshVoices();
      onOnline();
    });
    stops.push(() => handle.then((h) => h.remove()));
  } else {
    stops.push(onLanguagesChanged(() => refreshVoices()));
  }
  window.addEventListener('online', onOnline);
  stops.push(() => window.removeEventListener('online', onOnline));
  // Shown or hidden from Settings: the list follows at once, fetched if it's shown again.
  const onCatalogueShown = () => {
    render();
    onOnline();
  };
  window.addEventListener(CATALOGUE_SHOWN_EVENT, onCatalogueShown);
  stops.push(() => window.removeEventListener(CATALOGUE_SHOWN_EVENT, onCatalogueShown));

  if (isNative) {
    takeRestoredPick = () => {
      const pick = restoredPick;
      restoredPick = null;
      if (pick?.deckId) readDeck(null, null, pick.deckId, { then: (inspection) => onOpen(inspection, { known: false }) });
      else if (pick?.error?.code === 'NOT_A_DECK') setStatus(NOT_A_DECK);
      else if (pick && pick.error?.code !== 'CANCELLED') setStatus('Could not read the chosen file.');
    };
    stops.push(() => {
      takeRestoredPick = null;
    });
    takeRestoredPick();
  }
}
