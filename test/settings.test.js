// Covers which language and voice the settings view preselects. Every bug here
// was a precedence question: a deck's language is only a guess at the language,
// while a saved preference is the exact entry the user picked for it, and an
// empty picker is not the user choosing "None".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installEngine, freshImport, voice, settle } from './fakeEngine.mjs';

const MODULE = new URL('../src/ui/settings.js', import.meta.url).href;
const VOICES_MODULE = new URL('../src/audio/voices.js', import.meta.url).href;

// Some engines list a language twice: a bare code carrying one poor fallback
// voice, and a regional one carrying the real voices.
const SWEDISH_ENGINE = [
  voice('sv', 'robot svenska'),
  voice('sv-SE', 'Google svenska'),
  voice('sv-SE', 'Alva'),
  voice('en-US', 'Alex'),
];

async function render({ initial = [], prefs = null, deckName = 'Swedish sentences', languageHint = 'sv' } = {}) {
  const engine = installEngine({ initial, prefs });
  // settings.js and the copy of voices.js it imports must be the same
  // instance, so shorten the waits through that one before rendering.
  const { setVoiceTimeouts } = await import(VOICES_MODULE);
  setVoiceTimeouts({ maxWait: 60, watch: 2000 });
  const { renderSettings } = await import(MODULE);
  const app = engine.dom.window.document.getElementById('app');
  const started = [];
  renderSettings(app, {
    deck: { name: deckName, cards: [{}] },
    languageHint,
    deckHash: 'hash',
    onStart: (settings) => started.push(settings),
    onBack: () => {},
  });
  await settle();

  const pick = (role) => app.querySelector(`[data-role="${role}"]`);
  return {
    engine,
    app,
    started,
    targetLang: () => pick('target-lang').value,
    nativeLang: () => pick('native-lang').value,
    targetVoice: () => pick('target-voice').value,
    langOptions: () => [...pick('target-lang').options].map((o) => o.value),
    voiceRowHidden: () => pick('target-voice-wrap').classList.contains('hidden'),
    setTargetLang(code) { pick('target-lang').value = code; },
    start() { pick('start').dispatchEvent(new engine.dom.window.Event('click')); },
  };
}

test('a saved regional language is kept, not replaced by the deck guess', async () => {
  // The reported bug: picking "Swedish (Sweden)" and a voice, only for the
  // deck hint "sv" to reselect bare "Swedish" (the robot) on every load.
  const ui = await render({
    initial: SWEDISH_ENGINE,
    prefs: { targetLang: 'sv-SE', nativeLang: 'en-US', targetVoiceURI: 'Alva', nativeVoiceURI: '' },
  });
  assert.equal(ui.targetLang(), 'sv-SE');
  assert.equal(ui.targetVoice(), 'Alva');
});

test('a saved variant is kept even when the guess favours another one', async () => {
  // Pins the precedence itself rather than the happy accident of both landing
  // on the same entry: here the guess would pick sv-SE (two voices) but the
  // user deliberately chose bare sv, so that must survive.
  const ui = await render({
    initial: SWEDISH_ENGINE,
    prefs: { targetLang: 'sv', nativeLang: 'en-US', targetVoiceURI: '', nativeVoiceURI: '' },
  });
  assert.equal(ui.targetLang(), 'sv', 'a saved choice outranks the deck guess');
});

test('without a saved choice, the guess prefers the variant with real voices', async () => {
  const ui = await render({ initial: SWEDISH_ENGINE });
  assert.equal(ui.targetLang(), 'sv-SE', 'bare "sv" carries only the fallback voice');
});

test('a saved language for another language still yields to the deck', async () => {
  const ui = await render({
    initial: [...SWEDISH_ENGINE, voice('de-DE', 'Hans')],
    prefs: { targetLang: 'de-DE', nativeLang: 'en-US', targetVoiceURI: '', nativeVoiceURI: '' },
  });
  assert.equal(ui.targetLang(), 'sv-SE', 'a Swedish deck is not studied in German');
});

test('a saved language the engine no longer offers falls back to the guess', async () => {
  const ui = await render({
    initial: [voice('sv', 'robot svenska'), voice('en-US', 'Alex')],
    prefs: { targetLang: 'sv-SE', nativeLang: 'en-US', targetVoiceURI: 'Alva', nativeVoiceURI: '' },
  });
  assert.equal(ui.targetLang(), 'sv');
});

test('the deck name alone also resolves to the regional variant', async () => {
  const ui = await render({
    initial: SWEDISH_ENGINE, deckName: 'Swedish 10000 sentences', languageHint: undefined,
  });
  assert.equal(ui.targetLang(), 'sv-SE');
});

test('voices arriving late fill the picker in place', async () => {
  const ui = await render({ initial: [] });
  assert.deepEqual(ui.langOptions(), [''], 'nothing to offer yet');
  ui.engine.addVoices(voice('en-US', 'Alex'));
  await settle();
  ui.engine.addVoices(...SWEDISH_ENGINE.filter((v) => v.lang !== 'en-US'));
  await settle();
  assert.deepEqual(ui.langOptions().sort(), ['', 'en-US', 'sv', 'sv-SE']);
});

test('a late refresh keeps the choice made in the meantime', async () => {
  const ui = await render({ initial: [voice('sv', 'robot'), voice('sv-SE', 'Alva'), voice('sv-SE', 'Google')] });
  ui.setTargetLang('sv');
  ui.engine.addVoices(voice('de-DE', 'Hans'));
  await settle();
  assert.equal(ui.targetLang(), 'sv', 'the refresh must not undo a deliberate pick');
});

test('refreshes do not duplicate options', async () => {
  const ui = await render({ initial: [] });
  ui.engine.addVoices(voice('en-US', 'Alex'));
  await settle();
  ui.engine.addVoices(voice('sv-SE', 'Alva'));
  await settle();
  ui.engine.addVoices(voice('de-DE', 'Hans'));
  await settle();
  const options = ui.langOptions();
  assert.equal(new Set(options).size, options.length);
});

test('starting before any voices load does not erase the saved languages', async () => {
  // An empty picker reads back as "", which once overwrote a good value.
  const prefs = { targetLang: 'sv-SE', nativeLang: 'en-US', targetVoiceURI: 'Alva', nativeVoiceURI: '' };
  const ui = await render({ initial: [], prefs });
  ui.start();
  const saved = ui.engine.saved();
  assert.equal(saved.targetLang, 'sv-SE');
  assert.equal(saved.nativeLang, 'en-US');
  assert.equal(saved.targetVoiceURI, 'Alva');
});

test('choosing None with voices loaded is still honoured', async () => {
  const ui = await render({
    initial: SWEDISH_ENGINE,
    prefs: { targetLang: 'sv-SE', nativeLang: 'en-US', targetVoiceURI: '', nativeVoiceURI: '' },
  });
  ui.setTargetLang('');
  ui.start();
  assert.equal(ui.engine.saved().targetLang, '');
});

test('the single-voice variant hides the voice row', async () => {
  const ui = await render({
    initial: SWEDISH_ENGINE,
    prefs: { targetLang: 'sv', nativeLang: 'en-US', targetVoiceURI: '', nativeVoiceURI: '' },
  });
  assert.equal(ui.targetLang(), 'sv');
  assert.equal(ui.voiceRowHidden(), true, 'no choice to make with one voice');
});

test('a language with no voice at all is reported', async () => {
  const ui = await render({ initial: [voice('en-US', 'Alex')] });
  const missing = ui.app.querySelector('[data-role="target-lang-missing"]');
  assert.equal(missing.classList.contains('hidden'), false);
  assert.match(missing.textContent, /Swedish/);
});

test('a voice that arrives for the deck language replaces the stand-in and clears the warning', async () => {
  // The deck is Swedish, but only English and Finnish can speak at first, so the
  // picker holds some other language. Once Swedish arrives (the user added the
  // voice), that stand-in must not be "kept" as if the user had chosen it.
  const ui = await render({
    initial: [voice('en-US', 'Alex'), voice('fi-FI', 'Satu')],
    prefs: { targetLang: 'fi-FI', nativeLang: 'en-US', targetVoiceURI: '', nativeVoiceURI: '' },
  });
  assert.equal(ui.targetLang(), 'fi-FI');
  const missing = ui.app.querySelector('[data-role="target-lang-missing"]');
  assert.equal(missing.classList.contains('hidden'), false);

  ui.engine.addVoices(voice('sv-SE', 'Alva'));
  await settle();
  assert.equal(ui.targetLang(), 'sv-SE');
  assert.equal(missing.classList.contains('hidden'), true);
});

test('SV only has one gap: no thinking time, which comes back for the other directions', async () => {
  const ui = await render({ initial: SWEDISH_ENGINE, prefs: { direction: 'target-only', thinkingSeconds: 7, pauseSeconds: 12 } });
  const doc = ui.app.ownerDocument;
  assert.ok(ui.app.querySelector('[data-role="thinking-row"]').classList.contains('hidden'), 'no thinking time to set');
  assert.equal(ui.app.querySelector('[data-role="pause-label"]').textContent, 'Gap between sentences');
  ui.start();
  assert.equal(ui.started[0].thinkingMs, 0, 'nothing plays between the sentence and its shown translation');
  assert.equal(ui.started[0].pauseMs, 12000);
  assert.equal(JSON.parse(doc.defaultView.localStorage.getItem('language-listen:preferences')).thinkingSeconds, 7, 'the thinking time is kept');

  ui.app.querySelector('[data-chips="direction"] [data-value="target-to-native"]').dispatchEvent(new doc.defaultView.Event('click', { bubbles: true }));
  assert.ok(!ui.app.querySelector('[data-role="thinking-row"]').classList.contains('hidden'));
  ui.start();
  assert.equal(ui.started[1].thinkingMs, 7000);
});

test('speed and pitch step in tenths within their range, from the old sliders’ grid too', async () => {
  const ui = await render({ initial: SWEDISH_ENGINE, prefs: { targetTtsRate: 1.25, nativeTtsRate: 1.9, targetPitch: 0.1 } });
  const doc = ui.app.ownerDocument;
  const tap = (role, delta, times = 1) => {
    for (let i = 0; i < times; i++) ui.app.querySelector(`[data-step="${role}"][data-delta="${delta}"]`).dispatchEvent(new doc.defaultView.Event('click', { bubbles: true }));
  };
  const out = (role) => ui.app.querySelector(`[data-role="${role}-out"]`).textContent;
  assert.equal(out('target-tts-rate'), '1.25×');
  tap('target-tts-rate', 1);
  assert.equal(out('target-tts-rate'), '1.3×', 'onto the tenths');
  tap('native-tts-rate', 1, 3);
  assert.equal(out('native-tts-rate'), '2×', 'no faster than 2×');
  tap('target-pitch', -1, 3);
  assert.equal(out('target-pitch'), '0', 'no lower than 0');
  tap('native-pitch', -1, 3);
  ui.start();
  const s = ui.started[0];
  assert.equal(s.targetTtsRate, 1.3);
  assert.equal(JSON.parse(doc.defaultView.localStorage.getItem('language-listen:preferences')).nativePitch, 0.7);
});
