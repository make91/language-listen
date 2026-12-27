// Two screens and their sheets (the redesign of 2026-12-17, "Tuner's layout
// with Episodes' look"): Decks, the home screen, and Listen, the player. Check
// the sound, Tuning, Settings, the transcript and the end summary are sheets.
//
// A ready-made deck goes straight to Listen (its layout is known); your own
// deck goes through Card layout first, once. After that every deck
// starts in one tap with the settings it had last time. Tuning during a
// session restarts it at the card playing, with the counts and the sleep timer
// carried over.
import './style.css';
import { buildDeck, inspectApkg } from './anki/parser.js';
import { SessionManager } from './session/manager.js';
import { NativeSessionManager } from './session/nativeManager.js';
import { newSeed, resumeKey } from './session/shuffle.js';
import { saveDeckSession, loadDeckSession } from './session/deckSessions.js';
import { isNative, NativePlayback, readDeckBytes, syncResumePositions } from './native/playback.js';
import { setBackHandler, startBackButton } from './ui/backButton.js';
import { closeAllSheets, openSheet } from './ui/sheet.js';
import { startTheme } from './ui/theme.js';
import { renderDecks, closeDecks, DECKS_WANTED_EVENT } from './ui/decks.js';
import { renderListen } from './ui/listen.js';
import { renderSettings, defaultSettings } from './ui/settings.js';
import { openCheckSound } from './ui/checkSound.js';
import { shownLineChoices, withShownLines } from './ui/shownLines.js';
import { saveFieldMapping } from './anki/fieldMappingStore.js';
import { openAppSettings } from './ui/appSettings.js';
import { openEndSummary } from './ui/endSummary.js';
import { tileText } from './ui/tile.js';
import { layoutMode, onLayoutModeChange } from './ui/layout.js';
import { renderTranscriptPanel } from './ui/transcript.js';
import { icon } from './ui/icons.js';
import { loadPreferences, savePreferences } from './ui/preferences.js';

const app = document.getElementById('app');
// One screen at a time (phone), or columns side by side: see ui/layout.js.
const PHONE_CLASS = app.className;
let shown = 'decks'; // the screen on show: 'decks' | 'listen'

// The session playing (or paused), with what it was built from:
// {session, deck: {key, name, tile}, inspection, overrides, built, known}.
let current = null;
let leaveScreen = null;

function clearScreen() {
  leaveScreen?.();
  leaveScreen = null;
  closeDecks();
  closeAllSheets();
}

const isLive = (session) => session.status === 'running' || session.status === 'paused' || session.status === 'idle';

// A catalogue deck: its layout is known, so no Card layout.
const isKnown = (inspection) => Boolean(inspection.packId || inspection.packUrl);

function showDecks() {
  // On a wide screen the decks are a column beside Listen while a session lasts.
  if (layoutMode() === 'desk' && current && isLive(current.session)) {
    savePreferences({ decksCollapsed: false });
    return showListen();
  }
  clearScreen();
  shown = 'decks';
  app.className = PHONE_CLASS;
  app.style.gridTemplateColumns = '';
  setBackHandler(null);
  window.scrollTo(0, 0);
  renderDecks(app, {
    active: current && isLive(current.session) ? { session: current.session, deck: current.deck } : null,
    onOpen: openDeck,
    onResume: (inspection, record) => startSession(inspection, record.overrides, { ...record.settings }),
    onListen: showListen,
    onSettings: openAppSettings,
    onLayout: layoutChanged,
  });
}

function showListen() {
  if (!current) return showDecks();
  clearScreen();
  shown = 'listen';
  window.scrollTo(0, 0);
  const mode = layoutMode();
  if (mode === 'phone') {
    app.className = PHONE_CLASS;
    app.style.gridTemplateColumns = '';
    setBackHandler(showDecks);
    leaveScreen = renderListen(app, {
      session: current.session,
      deck: current.deck,
      onDecks: showDecks,
      onTuning: openTuning,
      // The router watches every session for its end (see watchEnd).
      onEnded: () => {},
    });
    return;
  }
  showColumns(mode);
}

// Listen and the transcript side by side, and on the widest screens the decks
// too. Either side column can be hidden to a strip with one button
// (remembered: hidden, it stays hidden); with nothing showing beside it,
// Listen has the screen to itself and its card text grows (focus).
function showColumns(mode) {
  const withDecks = mode === 'desk';
  // Back goes to Decks where they aren't on screen.
  setBackHandler(withDecks ? null : showDecks);
  app.className = 'cols';
  app.innerHTML = `
    ${withDecks ? '<div data-role="decks-col" class="col col-decks"></div>' : ''}
    <div class="col col-listen"><div data-role="listen-col" class="flex flex-col min-h-full max-w-xl mx-auto"></div></div>
    <section data-role="transcript-col" class="col col-transcript" aria-label="Transcript"></section>`;
  const $ = (role) => app.querySelector(`[data-role="${role}"]`);
  const prefs = () => loadPreferences();
  const decksHidden = () => !withDecks || Boolean(prefs().decksCollapsed);
  const transcriptHidden = () => Boolean(prefs().transcriptCollapsed);
  // The grid follows which side columns are open; Listen takes what is left.
  const arrange = () => {
    const strip = '72px';
    const side = 'minmax(0, 1fr)';
    const cols = [];
    if (withDecks) cols.push(prefs().decksCollapsed ? strip : '320px');
    cols.push('minmax(0, 1fr)');
    cols.push(transcriptHidden() ? strip : side);
    app.style.gridTemplateColumns = cols.join(' ');
    app.classList.toggle('cols-focus', decksHidden() && transcriptHidden());
  };
  // A hidden column's strip: one button that shows it again, pointing the way it opens.
  const strip = (col, role, label, onShow, flip) => {
    col.innerHTML = `<button data-role="${role}" class="icon-btn mt-1" aria-label="${label}" aria-expanded="false">${icon('chevron', `w-6 h-6${flip ? ' rotate-180' : ''}`)}</button>`;
    col.querySelector(`[data-role="${role}"]`).addEventListener('click', onShow);
  };

  let stopListen = null;
  const listen = () => {
    stopListen?.();
    stopListen = renderListen($('listen-col'), {
      session: current.session,
      deck: current.deck,
      onDecks: showDecks,
      onTuning: openTuning,
      onEnded: () => {},
      inColumn: true,
      decksShown: !decksHidden(),
    });
  };

  const decks = () => {
    const col = $('decks-col');
    col.classList.toggle('col-strip', decksHidden());
    if (decksHidden()) {
      closeDecks();
      strip(col, 'expand', 'Show decks', () => toggleDecks(false), false);
      return;
    }
    renderDecks(col, {
      active: { session: current.session, deck: current.deck },
      onOpen: openDeck,
      onResume: (inspection, record) => startSession(inspection, record.overrides, { ...record.settings }),
      // The deck playing is already beside them.
      onListen: () => {},
      onSettings: openAppSettings,
      onLayout: layoutChanged,
      onCollapse: () => toggleDecks(true),
    });
  };
  const toggleDecks = (collapsed) => {
    savePreferences({ decksCollapsed: collapsed });
    arrange();
    decks();
    listen();
    // Keyboard focus stays on the button that took its place.
    $(collapsed ? 'expand' : 'collapse')?.focus();
  };

  let stopTranscript = null;
  const transcript = () => {
    stopTranscript?.();
    stopTranscript = null;
    const col = $('transcript-col');
    col.classList.toggle('col-strip', transcriptHidden());
    if (transcriptHidden()) strip(col, 'show-transcript', 'Show transcript', () => toggleTranscript(false), true);
    else stopTranscript = renderTranscriptPanel(col, current.session, { onHide: () => toggleTranscript(true) });
  };
  const toggleTranscript = (collapsed) => {
    savePreferences({ transcriptCollapsed: collapsed });
    arrange();
    transcript();
    $(collapsed ? 'show-transcript' : 'hide-transcript')?.focus();
  };

  arrange();
  if (withDecks) decks();
  listen();
  transcript();
  leaveScreen = () => {
    stopListen?.();
    stopTranscript?.();
  };
}

// A deck file opened from another app while no Decks screen is showing (Listen, or the decks column hidden):
// Decks, which then opens it.
window.addEventListener(DECKS_WANTED_EVENT, () => showDecks());

// A window resized across a layout's edge (or a tablet turned): the same
// screen again, laid out for the new size.
onLayoutModeChange(() => {
  if (shown === 'listen' && current) showListen();
  else showDecks();
});

// Keys for a keyboard (the website, a tablet with one): Space plays and pauses,
// ← replays, → goes to the next card, as on the lock screen. Not while typing,
// and not while a sheet is open; Space on a focused button presses that button.
document.addEventListener('keydown', (event) => {
  if (!current || !isLive(current.session)) return;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (document.documentElement.classList.contains('sheet-open')) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select, [contenteditable]')) return;
  const session = current.session;
  if (event.key === ' ') {
    if (target?.closest('button, a, label, summary, [role="button"]')) return;
    event.preventDefault();
    if (session.status === 'paused') session.resume();
    else session.pause();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    session.replay();
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (session.currentCardIndex < session.queue.length - 1) session.jumpToCard(session.currentCardIndex + 1);
  }
});

// A deck opened for the first time.
async function openDeck(inspection, { known }) {
  const start = async (overrides) => {
    const settings = await defaultSettings({ languageHint: inspection.languageHint, deckName: inspection.deckName });
    startSession(inspection, overrides, settings);
  };
  // Returned, so the decks screen holds taps until the session has started (busy.js).
  if (known || isKnown(inspection)) return start(new Map());
  showDecks();
  openCheckSound(inspection, { onConfirm: start });
}

// options.stats, options.sleep: carried over from the session this one replaces (Tuning).
// options.attach: the native service's state when it is already playing this deck.
function startSession(inspection, overrides, settings, { stats = null, sleep = null, attach = null } = {}) {
  if (current) {
    current.stopWatching();
    current.session.detach();
  }
  const built = buildDeck(inspection, overrides);
  const deckKey = inspection.deckId ?? inspection.deckHash;
  const deck = { key: deckKey, name: built.name, tile: tileText(settings.targetLang, built.name) };
  const session =
    isNative && inspection.deckId
      ? new NativeSessionManager(built.cards, settings, inspection.deckHash, { deckId: inspection.deckId, deckName: built.name, tile: deck.tile, stats, sleep, attach })
      : new SessionManager(built.cards, settings, built.media, inspection.deckHash, { stats, sleep });
  // After the session is made: it gives a shuffled deck its seed, which is saved
  // so the same order comes back next time, and uses up a one-off startIndex.
  saveDeckSession({ deckKey, packUrl: inspection.packUrl, deckName: built.name, cardCount: built.cards.length, overrides, settings: session.settings });
  current = { session, deck, inspection, overrides, built, known: isKnown(inspection), stopWatching: watchEnd(session) };
  if (attach) {
    showDecks();
    return;
  }
  showListen();
  session.start();
}

// The end of a session, whichever screen is showing.
function watchEnd(session) {
  let done = false;
  const onProgress = () => {
    if (done || isLive(session)) return;
    done = true;
    session.removeEventListener('progress', onProgress);
    // Let this event finish before the screen changes under it.
    setTimeout(() => ended(session), 0);
  };
  session.addEventListener('progress', onProgress);
  return () => {
    done = true;
    session.removeEventListener('progress', onProgress);
  };
}

function ended(session) {
  if (!current || current.session !== session) return;
  const { inspection, overrides, deck } = current;
  current = null;
  showDecks();
  // After the 10-minute pause limit the session just closes; Decks offers Resume.
  if (session.endReason === 'pause-limit') return;
  openEndSummary(session, deck, {
    onKeepGoing: () => {
      const settings = { ...session.settings };
      if (session.endReason === 'finished') {
        // The whole deck heard: from the top, and a shuffled deck in a new order.
        if (settings.order === 'random') settings.shuffleSeed = newSeed();
        settings.startIndex = 0;
      }
      startSession(inspection, overrides, settings);
    },
  });
}

// Tuning: a sheet over Listen. On Done, the session playing takes the new
// settings from its next card on; only another order, a start card or other
// shown lines start it again, at the card playing.
function openTuning() {
  if (!current) return;
  const { session, inspection, built, known } = current;
  openSheet(
    (body, close) => {
      renderSettings(body, {
        deck: built,
        languageHint: inspection.languageHint,
        deckHash: inspection.deckHash,
        current: session.settings,
        doneLabel: 'Done',
        shownLines: shownLineChoices(inspection, current.overrides),
        onBack: close,
        onCheckSound: known
          ? null
          : () =>
              openCheckSound(inspection, {
                confirmLabel: 'Done',
                onConfirm: (overrides) => {
                  close();
                  restart({ ...session.settings }, overrides);
                },
              }),
        onStart: (settings, change) => {
          close();
          // Nothing changed: carry on as before. A restart would play the card
          // playing again from its start.
          if (!change && !settingsChanged(session.settings, settings)) return;
          // Timings, voices, speed and the like: the session playing takes them
          // from its next line on. Only another order, a start card or other
          // shown lines (the cards themselves change) need a new session.
          if (!change && !needsRestart(session.settings, settings)) {
            session.updateSettings(settings);
            const { inspection: ins, overrides: ov, built: b, deck: d } = current;
            saveDeckSession({ deckKey: d.key, packUrl: ins.packUrl, deckName: b.name, cardCount: b.cards.length, overrides: ov, settings: session.settings });
            return;
          }
          let overrides = current.overrides;
          // Other shown lines: the deck is built again with them. Your own deck
          // keeps the layout, as Card layout does.
          if (change?.shown) {
            overrides = withShownLines(inspection, overrides, change.shown);
            if (!known) for (const [modelId, mapping] of overrides) saveFieldMapping(inspection.deckHash, modelId, mapping);
          }
          restart(settings, overrides);
        },
      });
    },
    { full: true, label: 'Tuning' }
  );
}

// Whether Tuning's settings differ from the session's. A start card (start
// over, a new shuffle) always counts; so does a shuffle seed dropped to
// shuffle again.
function settingsChanged(before, after) {
  if (after.startIndex !== undefined) return true;
  const keys = new Set([...Object.keys(after), 'shuffleSeed']);
  return [...keys].some((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

// What only a new session can do: another order or shuffle, or a start card.
function needsRestart(before, after) {
  if (after.startIndex !== undefined) return true;
  return before.order !== after.order || (after.order === 'random' && before.shuffleSeed !== after.shuffleSeed);
}

function restart(settings, overrides) {
  if (!current) return;
  const { session, inspection } = current;
  // The same order: carry on at the card playing. Another order has its own saved place.
  if (settings.startIndex === undefined && resumeKey(inspection.deckHash, settings) === session.resumeKey) {
    settings.startIndex = session.currentCardIndex;
  }
  const sleep = session.sleepState();
  startSession(inspection, overrides, settings, {
    stats: session.sessionStats(),
    sleep: sleep && !sleep.fired ? { ms: sleep.remainingMs } : null,
  });
}

// Your own deck's card layout, changed from its menu on Decks. Card layout
// has saved it for the deck; the saved session (what Resume plays) takes it
// too, and the deck playing restarts with it at the card it was on.
function layoutChanged(inspection, overrides) {
  const deckKey = inspection.deckId ?? inspection.deckHash;
  if (current && current.deck.key === deckKey && isLive(current.session)) {
    current.inspection = inspection;
    restart({ ...current.session.settings }, overrides);
    return;
  }
  const record = loadDeckSession(deckKey);
  if (record) {
    saveDeckSession({ ...record, overrides, cardCount: buildDeck(inspection, overrides).cards.length });
  }
}

// The app opened again while its service still plays (it was swiped away):
// Decks with Now playing, attached to that session.
async function attachToService() {
  const state = await NativePlayback.getState().catch(() => null);
  if (!state || !state.deckId || (state.status !== 'running' && state.status !== 'paused')) return false;
  const record = loadDeckSession(state.deckId);
  if (!record) return false;
  try {
    const inspection = await inspectApkg(await readDeckBytes(state.deckId));
    inspection.deckId = state.deckId;
    if (record.packUrl) inspection.packUrl = record.packUrl;
    startSession(inspection, record.overrides, { ...record.settings }, { attach: state });
    return true;
  } catch (err) {
    console.warn('Language Listen: could not attach to the session playing.', err);
    return false;
  }
}

async function boot() {
  startTheme();
  startBackButton();
  if (isNative) {
    await syncResumePositions().catch(() => {});
    if (await attachToService()) return;
  }
  showDecks();
}

boot();
