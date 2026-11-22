import { getAvailableLanguages, onLanguagesChanged } from '../audio/voices.js';
import { escapeHtml } from './escapeHtml.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { loadResumeCardIndex, clearResumeCardIndex } from '../session/progress.js';
import { App } from '@capacitor/app';
import { isNative, NativePlayback } from '../native/playback.js';

const UNSPECIFIED = { code: '', label: 'None / unspecified' };

function languageOptions(languages, selected) {
  return [UNSPECIFIED, ...languages]
    .map(({ code, label }) => `<option value="${code}" ${code === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
}

function voiceOptions(voices, selectedURI) {
  return voices
    .map(({ voiceURI, name }) => `<option value="${voiceURI}" ${voiceURI === selectedURI ? 'selected' : ''}>${escapeHtml(name)}</option>`)
    .join('');
}

// Only worth showing a "Voice" picker when a language actually has more
// than one voice to choose from — most languages have exactly one, and
// forcing a choice there would just be clutter.
function syncVoicePicker({ langSelect, voiceWrap, voiceSelect, languages, preferredURI }) {
  const voices = languages.find((lang) => lang.code === langSelect.value)?.voices ?? [];
  voiceWrap.classList.toggle('hidden', voices.length <= 1);
  voiceSelect.innerHTML = voiceOptions(voices, preferredURI);
}

// Prefer an exact match for the browser's own language, else fall back to
// any voice sharing its primary subtag (e.g. "en" out of "en-GB"), else none.
function guessDefaultLang(languages) {
  const browserLang = navigator.language;
  if (languages.some((lang) => lang.code === browserLang)) return browserLang;
  const primary = browserLang?.split('-')[0];
  const partial = languages.find((lang) => lang.code.split('-')[0] === primary);
  return partial?.code ?? '';
}

// A voice's label includes its region ("Swedish (Sweden)"), which never
// matches a plain deck name like "Swedish 10000 sentences". Deriving the
// name from just the primary subtag ("sv") gives the bare language name
// ("Swedish") that people actually write in deck titles/metadata.
const bareLanguageNameCache = new Map();
function bareLanguageName(code) {
  const primary = code.split('-')[0];
  if (!bareLanguageNameCache.has(primary)) {
    let name;
    try {
      name = new Intl.DisplayNames(['en'], { type: 'language' }).of(primary);
    } catch {
      name = primary;
    }
    bareLanguageNameCache.set(primary, name);
  }
  return bareLanguageNameCache.get(primary);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Same language, ignoring region: "sv" and "sv-SE" are the same language in
// two spellings, which matters when one of them is what the user picked.
function sameLanguage(a, b) {
  if (!a || !b) return false;
  return a.split('-')[0].toLowerCase() === b.split('-')[0].toLowerCase();
}

// Of several entries for one language, the one with the most voices — a bare
// "sv" usually has just one fallback voice, while "sv-SE" has the real ones.
function bestOf(matches) {
  return matches.reduce((best, lang) => (lang.voices.length > best.voices.length ? lang : best)).code;
}

// Try each hint (an explicit deck language field first, then the deck name
// as a looser fallback) against the available voices — first as a language
// code ("sv" matching "sv-SE"), then as a display name ("Swedish"), matched
// as a whole word so it also works inside a longer hint like a deck title.
function inferTargetLangCode(languages, hints) {
  for (const hint of hints) {
    if (!hint) continue;
    const normalized = hint.trim().toLowerCase();
    if (!normalized) continue;

    // Engines sometimes list both a bare code and regional ones ("sv" beside
    // "sv-SE"); the bare entry tends to carry a single poor fallback voice,
    // so prefer whichever match offers the most voices to choose from.
    const codeMatches = languages.filter(
      (lang) => lang.code.toLowerCase() === normalized || lang.code.toLowerCase().startsWith(`${normalized}-`)
    );
    if (codeMatches.length) return bestOf(codeMatches);

    const nameMatches = languages.filter((lang) => {
      const name = bareLanguageName(lang.code).toLowerCase();
      return new RegExp(`\\b${escapeRegExp(name)}\\b`, 'i').test(normalized);
    });
    if (nameMatches.length) return bestOf(nameMatches);
  }
  return null;
}

export function renderSettings(container, { deck, languageHint, deckHash, onStart, onBack }) {
  const prefs = loadPreferences();
  // Only a deck with a shown field (romaji, pinyin, New words…) gets the setting for when they show.
  const hasReadings = deck.cards.some((card) => card.reading);
  const defaults = {
    direction: prefs.direction ?? 'target-to-native',
    order: prefs.order ?? 'sequential',
    thinkingSeconds: prefs.thinkingSeconds ?? 5,
    pauseSeconds: prefs.pauseSeconds ?? 10,
    repeatTarget: prefs.repeatTarget ?? false,
    repeatDelaySeconds: prefs.repeatDelaySeconds ?? 2,
    forceTts: prefs.forceTts ?? false,
    // Most beginners can't read the script yet, so the reading shows with the sentence unless they choose otherwise.
    readingDisplay: prefs.readingDisplay ?? 'with-sentence',
    targetVoiceURI: prefs.targetVoiceURI ?? '',
    nativeVoiceURI: prefs.nativeVoiceURI ?? '',
    deckAudioRate: prefs.deckAudioRate ?? 1,
    targetTtsRate: prefs.targetTtsRate ?? 1,
    nativeTtsRate: prefs.nativeTtsRate ?? 1,
    targetPitch: prefs.targetPitch ?? 1,
    nativePitch: prefs.nativePitch ?? 1,
  };
  const selectedAttr = (value, expected) => (value === expected ? 'selected' : '');

  const resumeCardIndex = loadResumeCardIndex(deckHash);
  const hasResumePoint = typeof resumeCardIndex === 'number' && resumeCardIndex > 0;

  container.innerHTML = `
    <div class="space-y-6">
      <button data-role="back" class="text-sm text-slate-400 hover:text-slate-200">&larr; Back</button>
      <div>
        <h2 class="text-xl font-semibold">${escapeHtml(deck.name)}</h2>
        <p class="text-sm text-slate-400">${deck.cards.length} card${deck.cards.length === 1 ? '' : 's'}</p>
      </div>

      <div class="space-y-4">
        <div>
          <label class="block text-sm text-slate-300 mb-1">Direction</label>
          <select data-role="direction" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
            <option value="target-to-native" ${selectedAttr(defaults.direction, 'target-to-native')}>Target language &rarr; Native language</option>
            <option value="native-to-target" ${selectedAttr(defaults.direction, 'native-to-target')}>Native language &rarr; Target language</option>
            <option value="target-only" ${selectedAttr(defaults.direction, 'target-only')}>Target language only (translation shown, not spoken)</option>
          </select>
        </div>

        <div>
          <label class="block text-sm text-slate-300 mb-1">Order</label>
          <select data-role="order" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
            <option value="sequential" ${selectedAttr(defaults.order, 'sequential')}>Sequential</option>
            <option value="random" ${selectedAttr(defaults.order, 'random')}>Random</option>
          </select>

          ${
            hasResumePoint
              ? `
            <div data-role="resume-note" class="mt-2 rounded-lg bg-slate-900 border border-slate-800 px-4 py-3 text-sm text-slate-300 ${defaults.order === 'sequential' ? '' : 'hidden'}">
              <p>You have saved progress at card ${resumeCardIndex + 1} of ${deck.cards.length}. Resuming there.</p>
              <label class="mt-2 flex items-center gap-2 text-slate-400">
                <input data-role="start-over" type="checkbox" class="rounded border-slate-700 bg-slate-900" />
                Start from card 1 instead
              </label>
            </div>
          `
              : ''
          }
        </div>

        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm text-slate-300 mb-1">Thinking time (s)</label>
            <input data-role="thinking" type="number" min="0" step="1" value="${defaults.thinkingSeconds}" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2" />
          </div>
          <div>
            <label class="block text-sm text-slate-300 mb-1">Pause after answer (s)</label>
            <input data-role="pause" type="number" min="0" step="1" value="${defaults.pauseSeconds}" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2" />
          </div>
        </div>

        <div>
          <label class="flex items-center gap-2 text-sm text-slate-300">
            <input data-role="repeat-target" type="checkbox" ${defaults.repeatTarget ? 'checked' : ''} class="rounded border-slate-700 bg-slate-900" />
            Repeat the target sentence once, after the answer
          </label>
          <div data-role="repeat-delay-wrap" class="mt-2 ${defaults.repeatTarget ? '' : 'hidden'}">
            <label class="block text-sm text-slate-300 mb-1">Repeat delay (s)</label>
            <input data-role="repeat-delay" type="number" min="0" step="1" value="${defaults.repeatDelaySeconds}" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2" />
          </div>
        </div>

        ${
          hasReadings
            ? `
        <div>
          <label class="block text-sm text-slate-300 mb-1">Shown lines (romanization, new words…)</label>
          <select data-role="reading-display" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
            <option value="with-sentence" ${selectedAttr(defaults.readingDisplay, 'with-sentence')}>With the sentence</option>
            <option value="with-answer" ${selectedAttr(defaults.readingDisplay, 'with-answer')}>With the translation</option>
            <option value="off" ${selectedAttr(defaults.readingDisplay, 'off')}>Off</option>
          </select>
        </div>`
            : ''
        }

        <label class="flex items-center gap-2 text-sm text-slate-300">
          <input data-role="force-tts" type="checkbox" ${defaults.forceTts ? 'checked' : ''} class="rounded border-slate-700 bg-slate-900" />
          Always use text-to-speech (ignore this deck's recorded audio)
        </label>

        <div data-role="deck-rate-wrap" class="${defaults.forceTts ? 'hidden' : ''}">
          <label class="block text-sm text-slate-300 mb-1">
            Deck audio speed: <span data-role="deck-rate-label">${defaults.deckAudioRate.toFixed(2)}x</span>
          </label>
          <input data-role="deck-rate" type="range" min="0.5" max="2" step="0.05" value="${defaults.deckAudioRate}" class="w-full" />
        </div>

        <div data-role="target-lang-missing" class="hidden rounded-lg border border-amber-800 px-3 py-2">
          <p data-role="target-lang-missing-text" class="text-sm text-amber-300"></p>
          ${
            isNative
              ? '<button data-role="add-voice" class="mt-2 text-sm rounded-lg border border-amber-700 px-3 py-1.5 text-amber-200 hover:border-amber-500">Add the voice</button>'
              : ''
          }
        </div>

        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm text-slate-300 mb-1">Target language (TTS)</label>
            <select data-role="target-lang" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
              <option value="">Loading voices…</option>
            </select>
            <div data-role="target-voice-wrap" class="mt-2 hidden">
              <label class="block text-xs text-slate-400 mb-1">Voice</label>
              <select data-role="target-voice" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-sm"></select>
            </div>
            <div class="mt-2">
              <label class="block text-xs text-slate-400 mb-1">
                Speed: <span data-role="target-tts-rate-label">${defaults.targetTtsRate.toFixed(2)}x</span>
              </label>
              <input data-role="target-tts-rate" type="range" min="0.5" max="2" step="0.05" value="${defaults.targetTtsRate}" class="w-full" />
            </div>
            <div class="mt-2">
              <label class="block text-xs text-slate-400 mb-1">
                Pitch: <span data-role="target-pitch-label">${defaults.targetPitch.toFixed(2)}</span>
              </label>
              <input data-role="target-pitch" type="range" min="0" max="2" step="0.05" value="${defaults.targetPitch}" class="w-full" />
            </div>
          </div>
          <div>
            <label class="block text-sm text-slate-300 mb-1">Native language (TTS)</label>
            <select data-role="native-lang" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
              <option value="">Loading voices…</option>
            </select>
            <div data-role="native-voice-wrap" class="mt-2 hidden">
              <label class="block text-xs text-slate-400 mb-1">Voice</label>
              <select data-role="native-voice" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-sm"></select>
            </div>
            <div class="mt-2">
              <label class="block text-xs text-slate-400 mb-1">
                Speed: <span data-role="native-tts-rate-label">${defaults.nativeTtsRate.toFixed(2)}x</span>
              </label>
              <input data-role="native-tts-rate" type="range" min="0.5" max="2" step="0.05" value="${defaults.nativeTtsRate}" class="w-full" />
            </div>
            <div class="mt-2">
              <label class="block text-xs text-slate-400 mb-1">
                Pitch: <span data-role="native-pitch-label">${defaults.nativePitch.toFixed(2)}</span>
              </label>
              <input data-role="native-pitch" type="range" min="0" max="2" step="0.05" value="${defaults.nativePitch}" class="w-full" />
            </div>
          </div>
        </div>
      </div>

      <button data-role="start" class="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-3 font-medium">
        Start session
      </button>
    </div>
  `;

  const targetLangSelect = container.querySelector('[data-role="target-lang"]');
  const nativeLangSelect = container.querySelector('[data-role="native-lang"]');
  const targetVoiceWrap = container.querySelector('[data-role="target-voice-wrap"]');
  const nativeVoiceWrap = container.querySelector('[data-role="native-voice-wrap"]');
  const targetVoiceSelect = container.querySelector('[data-role="target-voice"]');
  const nativeVoiceSelect = container.querySelector('[data-role="native-voice"]');

  // The browser may still be loading voice sets, so the first list can be
  // short or empty; this re-runs as more voices arrive (see
  // onLanguagesChanged) so the pickers fill in without a page reload.
  // `keep` carries the user's current choices across such a refresh.
  // Whether the deck's language had no voice at the last refresh.
  let targetMissing = false;
  const applyLanguages = (languages, keep = null) => {
    // Prefer inferring the target language from this specific deck (an
    // explicit language field, or a match in the deck's own name) over a
    // remembered choice from a previous, possibly different-language deck.
    const inferredTarget = inferTargetLangCode(languages, [languageHint, deck.name]);
    // The deck names its language but nothing can speak it: say so, rather than quietly keeping the last
    // deck's language (seen with a Japanese deck on a phone without a Japanese voice).
    // Only while voices are still arriving would this be premature, so it can
    // also go away again on a refresh that brings the missing language.
    const missing = container.querySelector('[data-role="target-lang-missing"]');
    const missingText = container.querySelector('[data-role="target-lang-missing-text"]');
    targetMissing = Boolean(languageHint && !inferTargetLangCode(languages, [languageHint]));
    if (targetMissing) {
      const name = /^[a-z]{2,3}([-_][a-z0-9]+)*$/i.test(languageHint.trim()) ? bareLanguageName(languageHint.trim()) : languageHint.trim();
      // On the phone the button opens the voice download screen, and coming back re-checks (see the resume listener).
      missingText.textContent = isNative
        ? `This deck is in ${name}, but the phone has no ${name} voice yet. Tap Add the voice, download ${name} there, then come back.`
        : `This deck is in ${name}, but this browser has no ${name} voice.`;
      missing.classList.remove('hidden');
    } else {
      missingText.textContent = '';
      missing.classList.add('hidden');
    }

    // A choice the user has already made outranks the inferred default, but
    // only if the newly arrived list still offers it. This applies to the
    // remembered preference too: inferring only gets us the deck's language
    // in general ("sv"), while a saved choice is the exact entry the user
    // picked for it ("sv-SE", the one with the good voices), so overriding it
    // with the inference would undo that choice on every single load.
    const offered = (code) => code && languages.some((lang) => lang.code === code);
    const savedTarget = 'targetLang' in prefs ? prefs.targetLang : null;
    const defaultTargetLang = (offered(keep?.target) ? keep.target : null)
      ?? (offered(savedTarget) && sameLanguage(savedTarget, inferredTarget) ? savedTarget : null)
      ?? inferredTarget
      ?? savedTarget
      ?? '';
    const defaultNativeLang = (offered(keep?.native) ? keep.native : null)
      ?? ('nativeLang' in prefs ? prefs.nativeLang : guessDefaultLang(languages));

    targetLangSelect.innerHTML = languageOptions(languages, defaultTargetLang);
    nativeLangSelect.innerHTML = languageOptions(languages, defaultNativeLang);

    syncVoicePicker({
      langSelect: targetLangSelect,
      voiceWrap: targetVoiceWrap,
      voiceSelect: targetVoiceSelect,
      languages,
      preferredURI: keep?.targetVoice || defaults.targetVoiceURI,
    });
    syncVoicePicker({
      langSelect: nativeLangSelect,
      voiceWrap: nativeVoiceWrap,
      voiceSelect: nativeVoiceSelect,
      languages,
      preferredURI: keep?.nativeVoice || defaults.nativeVoiceURI,
    });
  };

  // Changing the language picks a fresh default voice (whichever comes first)
  // rather than trying to carry over a voice choice made for a different
  // language. Bound once, outside applyLanguages, so a refresh of the lists
  // doesn't stack duplicate listeners; `latest` keeps them on current data.
  let latest = [];
  targetLangSelect.addEventListener('change', () =>
    syncVoicePicker({ langSelect: targetLangSelect, voiceWrap: targetVoiceWrap, voiceSelect: targetVoiceSelect, languages: latest })
  );
  nativeLangSelect.addEventListener('change', () =>
    syncVoicePicker({ langSelect: nativeLangSelect, voiceWrap: nativeVoiceWrap, voiceSelect: nativeVoiceSelect, languages: latest })
  );

  getAvailableLanguages().then((languages) => {
    latest = languages;
    applyLanguages(languages);

    // Voices that arrive after the first paint refresh the pickers in place,
    // keeping whatever the user has chosen meanwhile. Stops once this view
    // has been replaced by another screen.
    const unsubscribe = onLanguagesChanged((updated) => {
      if (!container.isConnected) {
        unsubscribe();
        return;
      }
      refreshLanguages(updated);
    });
  });

  // Keeps the user's current choices, except a target picked while the deck's
  // own language had no voice: that was only a stand-in, so a newly arrived
  // voice for the deck's language replaces it.
  function refreshLanguages(updated) {
    latest = updated;
    applyLanguages(updated, {
      target: targetMissing ? null : targetLangSelect.value,
      native: nativeLangSelect.value,
      targetVoice: targetMissing ? '' : targetVoiceSelect.value,
      nativeVoice: nativeVoiceSelect.value,
    });
  }

  if (isNative) {
    container.querySelector('[data-role="add-voice"]').addEventListener('click', () =>
      NativePlayback.installVoice().catch(() => {
        container.querySelector('[data-role="target-lang-missing-text"]').textContent +=
          " Open Android's Settings and search for Text-to-speech to add it.";
      })
    );
    // Back from the voice settings: the new voice shows up without reopening the deck.
    const resumed = App.addListener('resume', () => {
      if (!container.isConnected) {
        resumed.then((handle) => handle.remove());
        return;
      }
      getAvailableLanguages().then((languages) => {
        if (container.isConnected) refreshLanguages(languages);
      });
    });
  }

  if (hasResumePoint) {
    const orderSelect = container.querySelector('[data-role="order"]');
    const resumeNote = container.querySelector('[data-role="resume-note"]');
    orderSelect.addEventListener('change', () => {
      resumeNote.classList.toggle('hidden', orderSelect.value !== 'sequential');
    });
  }

  const repeatTargetCheckbox = container.querySelector('[data-role="repeat-target"]');
  const repeatDelayWrap = container.querySelector('[data-role="repeat-delay-wrap"]');
  repeatTargetCheckbox.addEventListener('change', () => {
    repeatDelayWrap.classList.toggle('hidden', !repeatTargetCheckbox.checked);
  });

  // Deck audio speed is meaningless once TTS is forced for everything.
  const forceTtsCheckbox = container.querySelector('[data-role="force-tts"]');
  const deckRateWrap = container.querySelector('[data-role="deck-rate-wrap"]');
  forceTtsCheckbox.addEventListener('change', () => {
    deckRateWrap.classList.toggle('hidden', forceTtsCheckbox.checked);
  });

  // Each of these sliders shows a live "1.25x" (or, for pitch, plain "1.25")
  // label while dragging — wired the same way regardless of which one it is.
  function wireLiveSlider(role, suffix = '') {
    const input = container.querySelector(`[data-role="${role}"]`);
    const label = container.querySelector(`[data-role="${role}-label"]`);
    input.addEventListener('input', () => {
      label.textContent = `${Number(input.value).toFixed(2)}${suffix}`;
    });
    return input;
  }

  const deckRateInput = wireLiveSlider('deck-rate', 'x');
  const targetTtsRateInput = wireLiveSlider('target-tts-rate', 'x');
  const nativeTtsRateInput = wireLiveSlider('native-tts-rate', 'x');
  const targetPitchInput = wireLiveSlider('target-pitch');
  const nativePitchInput = wireLiveSlider('native-pitch');

  container.querySelector('[data-role="back"]').addEventListener('click', onBack);

  container.querySelector('[data-role="start"]').addEventListener('click', () => {
    const value = (role) => container.querySelector(`[data-role="${role}"]`).value;
    const direction = value('direction');
    const order = value('order');
    const thinkingSeconds = Math.max(0, Number(value('thinking')) || 0);
    const pauseSeconds = Math.max(0, Number(value('pause')) || 0);
    const repeatTarget = repeatTargetCheckbox.checked;
    const repeatDelaySeconds = Math.max(0, Number(value('repeat-delay')) || 0);
    const forceTts = forceTtsCheckbox.checked;
    const readingDisplay = hasReadings ? value('reading-display') : defaults.readingDisplay;
    const nativeLang = value('native-lang') || undefined;
    const targetLang = value('target-lang') || undefined;
    const targetVoiceURI = value('target-voice') || undefined;
    const nativeVoiceURI = value('native-voice') || undefined;
    const deckAudioRate = Number(deckRateInput.value) || 1;
    const targetTtsRate = Number(targetTtsRateInput.value) || 1;
    const nativeTtsRate = Number(nativeTtsRateInput.value) || 1;
    // 0 is a valid pitch, so no "|| 1" fallback here (range inputs always
    // carry a valid numeric value anyway).
    const targetPitch = Number(targetPitchInput.value);
    const nativePitch = Number(nativePitchInput.value);

    // A language picker that had no options to show (voices hadn't loaded, or
    // this browser has none) reads back as empty — which must not be mistaken
    // for the user choosing "None" and overwrite a good remembered value.
    // Only an empty pick made against a populated list is a real choice.
    const hadOptions = latest.length > 0;
    const keepOrStored = (picked, key) =>
      picked ?? (hadOptions ? '' : (prefs[key] ?? ''));

    savePreferences({
      direction,
      order,
      thinkingSeconds,
      pauseSeconds,
      repeatTarget,
      repeatDelaySeconds,
      forceTts,
      readingDisplay,
      nativeLang: keepOrStored(nativeLang, 'nativeLang'),
      targetLang: keepOrStored(targetLang, 'targetLang'),
      targetVoiceURI: keepOrStored(targetVoiceURI, 'targetVoiceURI'),
      nativeVoiceURI: keepOrStored(nativeVoiceURI, 'nativeVoiceURI'),
      deckAudioRate,
      targetTtsRate,
      nativeTtsRate,
      targetPitch,
      nativePitch,
    });

    if (hasResumePoint && order === 'sequential' && container.querySelector('[data-role="start-over"]')?.checked) {
      clearResumeCardIndex(deckHash);
    }

    onStart({
      direction,
      order,
      thinkingMs: thinkingSeconds * 1000,
      pauseMs: pauseSeconds * 1000,
      repeatTarget,
      repeatDelayMs: repeatDelaySeconds * 1000,
      targetLang,
      nativeLang,
      targetVoiceURI,
      nativeVoiceURI,
      deckAudioRate,
      targetTtsRate,
      nativeTtsRate,
      targetPitch,
      nativePitch,
      forceTts,
      readingDisplay,
    });
  });
}
