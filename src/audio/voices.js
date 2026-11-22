import { isNative, NativePlayback } from '../native/playback.js';

// Some engines (seen on Android system TTS) report voice.lang with an
// underscore ("en_GB") instead of the hyphenated BCP-47 form ("en-GB").
// Intl.DisplayNames and our own code-matching logic both require the
// hyphenated form, so normalize before using a lang code for anything
// beyond passing it straight to the TTS engine itself.
export function normalizeLangCode(lang) {
  return lang.replace(/_/g, '-');
}

// The longest to block the first render on a browser that may never fire
// voiceschanged at all.
const MAX_WAIT_MS = 5000;
// How long to keep watching for voices that arrive after that first render.
// Generous on purpose: network voice sets can take well over MAX_WAIT_MS on a
// slow connection, and that is exactly the case that used to need a reload.
// Nothing is blocked while we wait, and the subscriber drops it on teardown.
const WATCH_MS = 60000;

// Both are overridable so tests can exercise the waiting without sitting
// through it; nothing in the app passes them.
let maxWaitMs = MAX_WAIT_MS;
let watchMs = WATCH_MS;
export function setVoiceTimeouts({ maxWait = MAX_WAIT_MS, watch = WATCH_MS } = {}) {
  maxWaitMs = maxWait;
  watchMs = watch;
}

function groupVoicesByLang(voices) {
  const groups = new Map();
  for (const voice of voices) {
    if (!voice.lang) continue;
    const code = normalizeLangCode(voice.lang);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(voice);
  }
  return groups;
}

function labelForLang(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
  } catch {
    return code;
  }
}

function buildWebLanguages(synth) {
  return [...groupVoicesByLang(synth.getVoices())]
    .map(([code, voices]) => ({
      code,
      label: labelForLang(code),
      voices: voices.map((voice) => ({ voiceURI: voice.voiceURI, name: voice.name })),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

async function getNativeLanguages() {
  const { voices } = await NativePlayback.getVoices();
  const groups = new Map();
  for (const voice of voices ?? []) {
    // Offered by the engine but not downloaded: it can't speak yet (see getVoiceAvailability).
    if (voice.installable) continue;
    const code = normalizeLangCode(voice.lang);
    if (!groups.has(code)) groups.set(code, []);
    // Downloaded voices come first, so a language's default voice works offline when it can.
    groups.get(code).push({ voiceURI: voice.name, name: voice.network ? `${voice.name} (online)` : voice.name });
  }
  return [...groups]
    .map(([code, list]) => ({ code, label: labelForLang(code), voices: list }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// speechSynthesis.getVoices() is often empty until the browser fires
// voiceschanged (notably Chrome, on first load), so wait for it once with a
// timeout fallback in case a browser never fires the event. The list that
// comes back may still be incomplete — see onLanguagesChanged below.
//
// Returns one entry per distinct language, each carrying its own voices —
// most languages will only have one (nothing more to pick), but some
// (seen on desktop with multiple Google TTS voices installed) have several,
// which the settings UI offers as a "Voice" choice only when there's an
// actual choice to make.
// In the Android app the native engine speaks, so its voices are the ones to
// offer; voiceURI is then the Android voice name, which the native session
// looks up again at speak time.
export function getAvailableLanguages() {
  if (isNative) return getNativeLanguages().catch(() => []);
  if (!('speechSynthesis' in window)) return Promise.resolve([]);

  const synth = window.speechSynthesis;
  const existing = buildWebLanguages(synth);
  // Already loaded: no reason to make the caller wait.
  if (existing.length) return Promise.resolve(existing);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      synth.removeEventListener('voiceschanged', onChanged);
      resolve(buildWebLanguages(synth));
    };
    const onChanged = () => {
      if (synth.getVoices().length) finish();
    };
    synth.addEventListener('voiceschanged', onChanged);
    const deadline = setTimeout(finish, maxWaitMs);
  });
}

// The list above is whatever was ready in time, which on Chrome is regularly
// only part of what the engine will eventually report: it fires voiceschanged
// again as further voice sets load (local first, network ones later). Callers
// that render the list should subscribe so it can fill in by itself, instead
// of leaving the user to reload the page until a complete list happens to
// arrive first.
//
// Calls back with the full language list whenever it grows, and returns an
// unsubscribe function. No-op where the engine isn't the page's own.
export function onLanguagesChanged(callback) {
  if (isNative || !('speechSynthesis' in window)) return () => {};

  const synth = window.speechSynthesis;
  let lastCount = synth.getVoices().length;
  const onChanged = () => {
    const count = synth.getVoices().length;
    // Chrome fires this event more than once with no change; only a genuinely
    // longer list is worth re-rendering the pickers for.
    if (count <= lastCount) return;
    lastCount = count;
    callback(buildWebLanguages(synth));
  };

  synth.addEventListener('voiceschanged', onChanged);
  const stop = setTimeout(() => synth.removeEventListener('voiceschanged', onChanged), watchMs);
  return () => {
    clearTimeout(stop);
    synth.removeEventListener('voiceschanged', onChanged);
  };
}

// For the deck catalogue: which languages can speak now, and (Android only)
// which the engine could download a voice for. Codes as the engine reports
// them, normalized ("sv-SE"); the catalogue matches on the language part.
export async function getVoiceAvailability() {
  if (isNative) {
    try {
      const { voices } = await NativePlayback.getVoices();
      const ready = new Set();
      const installable = new Set();
      for (const voice of voices ?? []) (voice.installable ? installable : ready).add(normalizeLangCode(voice.lang));
      return { ready: [...ready], installable: [...installable] };
    } catch {
      return { ready: [], installable: [] };
    }
  }
  const languages = await getAvailableLanguages();
  return { ready: languages.map((l) => l.code), installable: [] };
}
