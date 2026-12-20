// The "Ready-made decks" list on the first screen (DECK-CATALOGUE.md). Shows
// the saved copy of the index at once, then the fresh one. Every language is
// listed whether or not the phone can speak it yet: voices often arrive late,
// and someone who wants to learn a language may not know their phone can
// download its voice, so a missing one gets a way to add it instead of being
// hidden. Voices are checked again whenever the app comes back to the front
// (Android) or the browser reports more of them.
import { App } from '@capacitor/app';
import { escapeHtml } from './escapeHtml.js';
import { isNative, NativePlayback } from '../native/playback.js';
import { getVoiceAvailability, onLanguagesChanged } from '../audio/voices.js';
import { loadResumeCardIndex, saveResumeCardIndex, clearResumeCardIndex } from '../session/progress.js';
import { moveDeckSession } from '../session/deckSessions.js';
import { loadCachedIndex, fetchIndex, describePacks, formatSize, languageName } from '../catalogue/catalogue.js';

// Only one catalogue is on screen at a time; a new render drops the old one's listeners.
let teardown = null;

function details(pack) {
  const parts = [];
  if (pack.cards) parts.push(`${pack.cards.toLocaleString('en-US')} sentences`);
  if (pack.bytes && isNative && pack.local !== 'current') parts.push(formatSize(pack.bytes));
  return parts.join(' · ');
}

// resumable: the pack has a saved session (website), so it offers Resume beside Open.
function buttons(pack, busyId, resumable = false) {
  const primary = 'text-sm rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 font-medium disabled:opacity-50';
  const secondary = 'text-sm rounded-lg border border-slate-700 px-3 py-1.5 hover:border-slate-500 disabled:opacity-50';
  const busy = busyId !== null;
  if (busyId === pack.id) return `<button disabled class="${primary}">Downloading…</button>`;
  if (!isNative && resumable) {
    return `<button data-role="pack-resume" ${busy ? 'disabled' : ''} class="${primary}">Resume</button>
      <button data-role="pack-open" ${busy ? 'disabled' : ''} class="${secondary}">Open</button>`;
  }
  if (!isNative) return `<button data-role="pack-open" ${busy ? 'disabled' : ''} class="${primary}">Open</button>`;
  if (pack.local === 'current') return `<button data-role="pack-open" ${busy ? 'disabled' : ''} class="${primary}">Open</button>`;
  if (pack.local === 'outdated') {
    return `<button data-role="pack-open-old" ${busy ? 'disabled' : ''} class="${secondary}">Open</button>
      <button data-role="pack-update" ${busy ? 'disabled' : ''} class="${primary}">Update</button>`;
  }
  return `<button data-role="pack-download" ${busy ? 'disabled' : ''} class="${primary}">Download</button>`;
}

function voiceNote(pack) {
  if (pack.voice === 'ready') return '';
  const language = languageName(pack.lang);
  if (!isNative) {
    return `<p class="mt-2 text-xs text-amber-300">This browser has no ${escapeHtml(language)} voice. Chrome and Edge usually have one.</p>`;
  }
  const text =
    pack.voice === 'installable'
      ? `No ${escapeHtml(language)} voice on this phone yet. Your phone can download one: tap Add the voice, download ${escapeHtml(language)} there, then come back.`
      : `Your speech engine has no ${escapeHtml(language)} voice. Google's Speech Services has many languages: install it from Play, then choose it under Text-to-speech output in Android's settings.`;
  return `
    <div class="mt-2 flex items-start justify-between gap-3">
      <p class="text-xs text-amber-300">${text}</p>
      <button data-role="pack-voice" class="shrink-0 text-xs rounded-lg border border-amber-700 px-2.5 py-1 text-amber-200 hover:border-amber-500">${
        pack.voice === 'installable' ? 'Add the voice' : 'Voice settings'
      }</button>
    </div>`;
}

// error: a message for this row only, shown under it, where the tap was.
function packRow(pack, busyId, error, resumable = false) {
  return `
    <div data-pack-id="${escapeHtml(pack.id)}" class="rounded-lg bg-slate-900 border border-slate-800 px-4 py-3">
      <div class="flex items-center justify-between gap-3">
        <div class="min-w-0">
          <p class="truncate font-medium">${escapeHtml(pack.name)}</p>
          <p class="text-xs text-slate-500">${escapeHtml(details(pack))}</p>
          ${pack.description ? `<p class="mt-0.5 text-xs text-slate-400">${escapeHtml(pack.description)}</p>` : ''}
          ${pack.local === 'outdated' ? '<p class="mt-0.5 text-xs text-emerald-400">Update available</p>' : ''}
        </div>
        <div class="flex gap-2 shrink-0">${buttons(pack, busyId, resumable)}</div>
      </div>
      ${voiceNote(pack)}
      ${error ? `<p data-role="pack-error" class="mt-2 text-sm text-red-300">${escapeHtml(error)}</p>` : ''}
    </div>`;
}

// container: an empty element on the first screen.
// openNative(deckId, {packId, beforeOpen}): parse and open a deck in the app's store.
// openBytes(blob, url): parse and open a deck downloaded from url (website).
// localDecks: [{deckHash, packId}] in the app's store (Android).
// resumable: the hashes of packs with a saved session; resumePack(pack) resumes one (website).
export function renderCatalogue(container, { openNative, openBytes, localDecks = [], resumable = new Set(), resumePack = () => {} }) {
  teardown?.();
  let alive = true;
  const stops = [];
  teardown = () => {
    alive = false;
    stops.forEach((stop) => stop());
    teardown = null;
  };

  let index = loadCachedIndex();
  let availability = { ready: [], installable: [] };
  let voicesKnown = false;
  let fetchState = 'loading'; // 'loading' | 'ok' | 'failed'
  let busyId = null;
  // The list can be long, so an error goes in the row it belongs to: {packId, text}.
  let error = null;
  const decks = localDecks.map((d) => ({ deckId: d.deckHash, packId: d.packId ?? null }));

  function render() {
    if (!alive || !container.isConnected) return;
    const packs = index ? describePacks(index.packs, availability, decks) : [];
    // Until voices are known, every pack would look voiceless: show no notes yet.
    const shown = voicesKnown ? packs : packs.map((p) => ({ ...p, voice: 'ready' }));
    let note = '';
    if (!index && fetchState === 'loading') note = 'Loading the list of decks…';
    else if (!index && fetchState === 'failed') note = 'Connect to the internet to see the ready-made decks.';
    else if (index && !packs.length) note = 'No ready-made decks yet.';
    container.innerHTML = `
      <div class="space-y-2">
        <p class="text-sm text-slate-400">Ready-made decks</p>
        ${note ? `<p class="text-sm text-slate-500">${note}</p>` : ''}
        ${shown.map((pack) => packRow(pack, busyId, error?.packId === pack.id ? error.text : '', resumable.has(pack.sha256))).join('')}
        ${index?.attribution && packs.length ? `<p class="text-xs text-slate-500">${escapeHtml(index.attribution)}</p>` : ''}
      </div>`;
    bind(packs);
  }

  function bind(packs) {
    container.querySelectorAll('[data-pack-id]').forEach((row) => {
      const pack = packs.find((p) => p.id === row.dataset.packId);
      if (!pack) return;
      row.querySelector('[data-role="pack-download"]')?.addEventListener('click', () => download(pack));
      row.querySelector('[data-role="pack-update"]')?.addEventListener('click', () => download(pack, pack.localDeckId));
      row.querySelector('[data-role="pack-open"]')?.addEventListener('click', () => open(pack));
      row.querySelector('[data-role="pack-resume"]')?.addEventListener('click', () => resumePack(pack));
      row.querySelector('[data-role="pack-open-old"]')?.addEventListener('click', () => openNative(pack.localDeckId, { packId: pack.id }));
      row.querySelector('[data-role="pack-voice"]')?.addEventListener('click', () => addVoice(pack));
    });
  }

  async function open(pack) {
    if (isNative) {
      openNative(pack.sha256, { packId: pack.id });
      return;
    }
    // The website keeps no copy: it fetches the deck each time, and the
    // browser's cache usually answers (the file name carries the hash).
    busyId = pack.id;
    error = null;
    render();
    try {
      const response = await fetch(pack.url);
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      const blob = await response.blob();
      busyId = null;
      render();
      openBytes(blob, pack.url);
    } catch {
      busyId = null;
      error = { packId: pack.id, text: `Could not download ${pack.name}. Check the connection and try again.` };
      render();
    }
  }

  // replaces: the deck id of the older version, for an update.
  async function download(pack, replaces = null) {
    busyId = pack.id;
    error = null;
    render();
    let deckId;
    try {
      ({ deckId } = await NativePlayback.downloadPack({ url: pack.url, sha256: pack.sha256 }));
    } catch {
      busyId = null;
      error = { packId: pack.id, text: `Could not download ${pack.name}. Check the connection and try again.` };
      render();
      return;
    }
    busyId = null;
    render();
    openNative(deckId, {
      packId: pack.id,
      // Runs once the new copy has opened fine, so a failed update keeps the old deck.
      beforeOpen: replaces
        ? async () => {
            const position = loadResumeCardIndex(replaces);
            if (position !== null) saveResumeCardIndex(deckId, position);
            clearResumeCardIndex(replaces);
            moveDeckSession(replaces, deckId);
            await NativePlayback.moveResumePosition({ from: replaces, to: deckId });
            await NativePlayback.removeDeck({ deckId: replaces });
          }
        : null,
    });
  }

  async function addVoice(pack) {
    try {
      await NativePlayback.installVoice();
    } catch {
      error = { packId: pack.id, text: "Open Android's Settings and search for Text-to-speech to add a voice." };
      render();
    }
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
  function loadIndex() {
    clearTimeout(retry);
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
    // Back from anywhere: the network may be on now, and the list may have changed.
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
}

// Called when the first screen is left, so its listeners don't outlive it.
export function closeCatalogue() {
  teardown?.();
}
