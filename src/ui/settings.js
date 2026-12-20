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


// Which languages a deck plays in, before anyone has looked at a picker: a
// language the user chose (for this deck, or last time for the same language)
// wins over the deck's guess, as long as the engine still offers it.
// keep: {target, native} chosen for this very deck, outranking everything.
export function resolveLanguages(languages, { languageHint, deckName, prefs, keep = null }) {
  const inferredTarget = inferTargetLangCode(languages, [languageHint, deckName]);
  const targetMissing = Boolean(languageHint && !inferTargetLangCode(languages, [languageHint]));
  const offered = (code) => code && languages.some((lang) => lang.code === code);
  const savedTarget = 'targetLang' in prefs ? prefs.targetLang : null;
  const targetLang = (offered(keep?.target) ? keep.target : null)
    ?? (offered(savedTarget) && sameLanguage(savedTarget, inferredTarget) ? savedTarget : null)
    ?? inferredTarget
    ?? savedTarget
    ?? '';
  const nativeLang = (offered(keep?.native) ? keep.native : null)
    ?? ('nativeLang' in prefs ? prefs.nativeLang : guessDefaultLang(languages));
  return { targetLang, nativeLang, targetMissing };
}

// A voice of the language: the preferred one if it belongs to it, else the language's first.
function pickVoice(languages, code, preferredURI) {
  const voices = languages.find((lang) => lang.code === code)?.voices ?? [];
  return voices.find((v) => v.voiceURI === preferredURI)?.voiceURI ?? voices[0]?.voiceURI;
}

// The remembered defaults, in the shape the session takes. Seconds in the
// preferences, milliseconds in a session.
function baseSettings(prefs) {
  return {
    direction: prefs.direction ?? 'target-to-native',
    order: prefs.order ?? 'sequential',
    // SV only has one gap between sentences, the pause; the thinking time is kept for the other directions.
    thinkingMs: prefs.direction === 'target-only' ? 0 : (prefs.thinkingSeconds ?? 5) * 1000,
    pauseMs: (prefs.pauseSeconds ?? 10) * 1000,
    repeatTarget: prefs.repeatTarget ?? false,
    repeatDelayMs: (prefs.repeatDelaySeconds ?? 2) * 1000,
    forceTts: prefs.forceTts ?? false,
    // Most beginners can't read the script yet, so the reading shows with the sentence unless they choose otherwise.
    readingDisplay: prefs.readingDisplay ?? 'with-sentence',
    deckAudioRate: prefs.deckAudioRate ?? 1,
    targetTtsRate: prefs.targetTtsRate ?? 1,
    nativeTtsRate: prefs.nativeTtsRate ?? 1,
    targetPitch: prefs.targetPitch ?? 1,
    nativePitch: prefs.nativePitch ?? 1,
  };
}

// Settings for a deck opened for the first time: no form in front of Play,
// so the defaults have to be good. A shuffled default gets its seed from the session.
export async function defaultSettings({ languageHint, deckName }) {
  const prefs = loadPreferences();
  const languages = await getAvailableLanguages();
  const { targetLang, nativeLang } = resolveLanguages(languages, { languageHint, deckName, prefs });
  return {
    ...baseSettings(prefs),
    targetLang: targetLang || undefined,
    nativeLang: nativeLang || undefined,
    targetVoiceURI: pickVoice(languages, targetLang, prefs.targetVoiceURI),
    nativeVoiceURI: pickVoice(languages, nativeLang, prefs.nativeVoiceURI),
  };
}

// The rhythm of one card, drawn to scale: what you hear, and the gaps.
function timeline(s) {
  // The word on top, its seconds under it, so a narrow phone has room for each word.
  // A gap is never narrower than its word; the spoken parts give way instead.
  const block = (word, seconds, grow, cls, gapBlock = false) =>
    `<div class="flex flex-col items-center justify-center overflow-hidden rounded-md px-1 leading-tight ${cls}" style="flex:${grow} 1 0;min-width:${gapBlock ? 'max-content' : '0'}">
      <span class="max-w-full truncate text-xs font-bold">${word}</span>${seconds ? `<span class="text-[11px] font-semibold opacity-80">${seconds}</span>` : ''}
    </div>`;
  const gap = (sec) => Math.min(2.6, Math.max(1.4, sec / 4));
  // Each spoken part by its language, in the order the direction plays them.
  // The repeat is always the sentence in the language you're learning.
  const target = block(s.targetName || 'Sentence', s.targetName ? 'sentence' : '', 3.2, 'bg-ink text-bg');
  const native = block(s.nativeName || 'Translation', s.nativeName ? 'translation' : '', 3.2, 'bg-pet text-onpet');
  const [first, second] =
    s.direction === 'native-to-target' ? [native, target] : s.direction === 'target-only' ? [target, block('Shown', 'not spoken', 3, 'bg-sea text-ink')] : [target, native];
  const parts = [
    first,
    s.thinkingS > 0 ? block('Think', `${s.thinkingS} s`, gap(s.thinkingS), 'border-2 border-dashed border-ink2 text-ink', true) : '',
    second,
    s.repeat ? block('Again', s.repeatDelayS ? `+${s.repeatDelayS} s` : '', 2.4, 'bg-ink text-bg') : '',
    s.pauseS > 0 ? block(s.direction === 'target-only' ? 'Gap' : 'Pause', `${s.pauseS} s`, gap(s.pauseS), 'bg-sea text-ink2', true) : '',
  ];
  return `<div class="flex gap-1 h-12" aria-hidden="true">${parts.join('')}</div>`;
}

// "sv-SE" → "Swedish", for the rhythm row; '' when unknown.
function englishName(code) {
  if (!code) return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code.split(/[-_]/)[0]) ?? '';
  } catch {
    return '';
  }
}

// − value +. Seconds by default (whole seconds, 0 to 60); speed and pitch
// pass their own step, range and unit. Steppers rather than sliders, so that
// scrolling the sheet can never move one.
function stepper(role, value, label, { step = 1, min = 0, max = 60, unit = ' s' } = {}) {
  return `
    <div data-role="${role}-row" class="flex items-center justify-between gap-3">
      <span data-role="${role}-label" class="font-semibold">${label}</span>
      <div class="stepper">
        <button type="button" data-step="${role}" data-delta="-1" aria-label="${label}: less">−</button>
        <output data-role="${role}-out">${formatStep(value, step)}${unit}</output>
        <button type="button" data-step="${role}" data-delta="1" aria-label="${label}: more">+</button>
        <input type="hidden" data-role="${role}" value="${value}" data-inc="${step}" data-min="${min}" data-max="${max}" data-unit="${unit}" />
      </div>
    </div>`;
}

// 1.25, 1.3 or 1 for a step of 0.1; whole numbers for a step of 1.
function formatStep(value, step) {
  return step >= 1 ? String(value) : String(Number(Number(value).toFixed(2)));
}

// Speed (0.5× to 2×) and pitch (0 to 2) in tenths. A value from the old
// sliders' 0.05 grid (1.25) moves onto the tenths with its first step.
const SPEED = { step: 0.1, min: 0.5, max: 2, unit: '×' };
const PITCH = { step: 0.1, min: 0, max: 2, unit: '' };

function chips(role, options, selected) {
  return `
    <div class="flex flex-wrap gap-2" role="group" data-chips="${role}">
      ${options.map(([value, label]) => `<button type="button" class="chip" data-value="${value}" aria-pressed="${value === selected}">${escapeHtml(label)}</button>`).join('')}
      <input type="hidden" data-role="${role}" value="${selected}" />
    </div>`;
}


// A language's short name for the direction chips: "SV" for Swedish.
function shortName(code, fallback) {
  return code ? code.split('-')[0].toUpperCase() : fallback;
}

// Tuning: everything set once per deck, in a sheet over Listen (or before the
// first play of a deck from your own file). The first section is the one people
// adjust: the rhythm of one card. Languages and voices are one level down.
//
// current: this deck's settings when it has been played before (they win over
// the remembered defaults). onStart(settings, change) on Done; change is
// {shown: [field names]} when the shown lines were changed, else undefined.
// onCheckSound: opens the field layout (own decks). doneLabel: the Done
// button's text. shownLines: {fields: [{name, on}]}, the deck's fields that can
// be shown under a card without being spoken (New words, Romaji…), so they can
// be switched on here; without it, only where the deck's shown lines go.
export function renderSettings(container, { deck, languageHint, deckHash, onStart, onBack, current = null, onCheckSound = null, doneLabel = 'Start', shownLines = null }) {
  const prefs = loadPreferences();
  // Only a deck with a shown field (romaji, pinyin, New words…) gets the setting for when they show.
  const hasReadings = deck.cards.some((card) => card.reading);
  const shownFieldChoices = shownLines?.fields ?? [];
  const base = current ?? baseSettings(prefs);
  const defaults = {
    direction: base.direction ?? 'target-to-native',
    order: base.order ?? 'sequential',
    // In SV only the session's thinking time is 0; the remembered one comes back for the other directions.
    thinkingSeconds:
      base.direction === 'target-only' ? (prefs.thinkingSeconds ?? 5) : Math.round((base.thinkingMs ?? 5000) / 1000),
    pauseSeconds: Math.round((base.pauseMs ?? 10000) / 1000),
    repeatTarget: base.repeatTarget ?? false,
    repeatDelaySeconds: Math.round((base.repeatDelayMs ?? 2000) / 1000),
    forceTts: base.forceTts ?? false,
    readingDisplay: base.readingDisplay ?? 'with-sentence',
    targetVoiceURI: current?.targetVoiceURI ?? prefs.targetVoiceURI ?? '',
    nativeVoiceURI: current?.nativeVoiceURI ?? prefs.nativeVoiceURI ?? '',
    deckAudioRate: base.deckAudioRate ?? 1,
    targetTtsRate: base.targetTtsRate ?? 1,
    nativeTtsRate: base.nativeTtsRate ?? 1,
    targetPitch: base.targetPitch ?? 1,
    nativePitch: base.nativePitch ?? 1,
  };
  let shuffleSeed = base.order === 'random' ? base.shuffleSeed : undefined;
  let reshuffle = false;
  let startOver = false;
  const hasDeckAudio = deck.cards.some((card) => card.frontAudio?.length || card.backAudio?.length);
  const resumeCardIndex = loadResumeCardIndex(deckHash);
  const hasResumePoint = !current && typeof resumeCardIndex === 'number' && resumeCardIndex > 0;
  const T = shortName(current?.targetLang ?? prefs.targetLang ?? languageHint, 'Target');
  const N = shortName(current?.nativeLang ?? prefs.nativeLang, 'Native');

  container.innerHTML = `
    <div class="space-y-6 pb-2">
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2 min-w-0">
          ${onBack ? '<button data-role="back" class="icon-btn shrink-0" aria-label="Back">←</button>' : ''}
          <div class="min-w-0">
            <h2 class="font-display text-2xl">Tuning</h2>
            <p class="text-sm muted break-words">${escapeHtml(deck.name)} · ${deck.cards.length.toLocaleString('en-US')} card${deck.cards.length === 1 ? '' : 's'}</p>
          </div>
        </div>
        <button data-role="start" class="btn btn-sm shrink-0">${escapeHtml(doneLabel)}</button>
      </div>

      <section class="space-y-3">
        <h3 class="label">Rhythm of one card</h3>
        <div data-role="timeline"></div>
        ${stepper('thinking', defaults.thinkingSeconds, 'Thinking time')}
        ${stepper('pause', defaults.pauseSeconds, 'Pause after the answer')}
        <label class="flex items-center justify-between gap-3">
          <span data-role="repeat-label" class="font-semibold">Say the sentence again after the translation</span>
          <input data-role="repeat-target" type="checkbox" class="switch" ${defaults.repeatTarget ? 'checked' : ''} />
        </label>
        <div data-role="repeat-delay-wrap" class="${defaults.repeatTarget ? '' : 'hidden'}">
          ${stepper('repeat-delay', defaults.repeatDelaySeconds, 'Gap before it')}
        </div>
      </section>

      <section class="space-y-2">
        <h3 class="label">Direction</h3>
        ${chips('direction', [['target-to-native', `${T} → ${N}`], ['native-to-target', `${N} → ${T}`], ['target-only', `${T} only`]], defaults.direction)}
        <p data-role="direction-note" class="text-sm muted"></p>
      </section>

      ${
        shownFieldChoices.length
          ? `<section class="space-y-2">
              <h3 class="label">Shown lines, not spoken</h3>
              <div class="flex flex-wrap gap-2" data-role="shown-fields">
                ${shownFieldChoices.map((f) => `<button type="button" class="chip" data-field="${escapeHtml(f.name)}" aria-pressed="${f.on && defaults.readingDisplay !== 'off'}">${escapeHtml(f.name)}</button>`).join('')}
              </div>
              <div data-role="reading-where" class="${shownFieldChoices.some((f) => f.on) && defaults.readingDisplay !== 'off' ? '' : 'hidden'}">
                ${chips('reading-display', [['with-sentence', 'With the sentence'], ['with-answer', 'With the translation']], defaults.readingDisplay === 'off' ? 'with-sentence' : defaults.readingDisplay)}
              </div>
            </section>`
          : hasReadings
            ? `<section class="space-y-2">
                <h3 class="label">Shown lines (romanization, new words…)</h3>
                ${chips('reading-display', [['with-sentence', 'With the sentence'], ['with-answer', 'With the translation'], ['off', 'Off']], defaults.readingDisplay)}
              </section>`
            : ''
      }

      <section class="space-y-2">
        <h3 class="label">Order</h3>
        <div class="flex flex-wrap items-center gap-2">
          ${chips('order', [['sequential', 'In order'], ['random', 'Shuffled']], defaults.order)}
          <button type="button" data-role="reshuffle" class="btn btn-q btn-sm ${defaults.order === 'random' ? '' : 'hidden'}">Shuffle again</button>
        </div>
        <p data-role="order-note" class="text-sm muted">${defaults.order === 'random' ? 'A shuffle keeps its order and your place until you shuffle again.' : ''}</p>
        ${
          hasResumePoint
            ? `<div data-role="resume-note" class="flex items-center justify-between gap-3 ${defaults.order === 'sequential' ? '' : 'hidden'}">
                <span class="text-sm">Starts at card ${resumeCardIndex + 1}, where you stopped.</span>
                <label class="flex items-center gap-2 text-sm font-semibold"><input data-role="start-over" type="checkbox" class="switch" /> From card 1</label>
              </div>`
            : ''
        }
        ${current ? '<button type="button" data-role="start-over-now" class="btn btn-q btn-sm">Start over from card 1</button>' : ''}
      </section>

      <section class="space-y-3">
        <h3 class="label">Voices and speed</h3>
        <div data-role="target-lang-missing" class="hidden rounded-lg border-2 border-dashed border-line p-3">
          <p data-role="target-lang-missing-text" class="text-sm"></p>
          ${isNative ? '<button type="button" data-role="add-voice" class="btn btn-o btn-sm mt-2">Add the voice</button>' : ''}
        </div>
        <div class="rounded-xl border border-line p-3 space-y-3">
          <label class="block space-y-1">
            <span class="label">The language you're learning</span>
            <select data-role="target-lang" class="field"><option value="">Loading voices…</option></select>
          </label>
          <label data-role="target-voice-wrap" class="block space-y-1 hidden">
            <span class="label">Voice</span>
            <select data-role="target-voice" class="field"></select>
          </label>
          ${stepper('target-tts-rate', defaults.targetTtsRate, 'Speed', SPEED)}
          ${stepper('target-pitch', defaults.targetPitch, 'Pitch', PITCH)}
        </div>
        <div class="rounded-xl border border-line p-3 space-y-3">
          <label class="block space-y-1">
            <span class="label">Translations in</span>
            <select data-role="native-lang" class="field"><option value="">Loading voices…</option></select>
          </label>
          <label data-role="native-voice-wrap" class="block space-y-1 hidden">
            <span class="label">Voice</span>
            <select data-role="native-voice" class="field"></select>
          </label>
          ${stepper('native-tts-rate', defaults.nativeTtsRate, 'Speed', SPEED)}
          ${stepper('native-pitch', defaults.nativePitch, 'Pitch', PITCH)}
        </div>
        <div class="${hasDeckAudio ? '' : 'hidden'} rounded-xl border border-line p-3 space-y-3">
          <label class="flex items-center justify-between gap-3">
            <span class="font-semibold">Always use text-to-speech<span class="block text-sm font-normal muted">Ignore this deck's recorded audio</span></span>
            <input data-role="force-tts" type="checkbox" class="switch" ${defaults.forceTts ? 'checked' : ''} />
          </label>
          <div data-role="deck-rate-wrap" class="${defaults.forceTts ? 'hidden' : ''}">
            ${stepper('deck-rate', defaults.deckAudioRate, 'Recorded audio speed', SPEED)}
          </div>
        </div>
      </section>


      ${
        onCheckSound
          ? `<section><button type="button" data-role="check-sound" class="row">
              <span class="flex-1"><span class="block font-semibold">Card layout</span><span class="block text-sm muted">Which field is spoken first, second, or only shown</span></span>
              <span aria-hidden="true">›</span>
            </button></section>`
          : ''
      }
    </div>
  `;

  const $ = (role) => container.querySelector(`[data-role="${role}"]`);
  const targetLangSelect = $('target-lang');
  const nativeLangSelect = $('native-lang');
  const targetVoiceWrap = $('target-voice-wrap');
  const nativeVoiceWrap = $('native-voice-wrap');
  const targetVoiceSelect = $('target-voice');
  const nativeVoiceSelect = $('native-voice');
  const repeatTargetCheckbox = $('repeat-target');
  const forceTtsCheckbox = $('force-tts');

  // SV only: one gap between sentences. The thinking time is hidden (and
  // plays as 0) but kept, so it is back when another direction is chosen.
  function drawTimeline() {
    const only = $('direction').value === 'target-only';
    $('thinking-row').classList.toggle('hidden', only);
    const pauseLabel = only ? 'Gap between sentences' : 'Pause after the answer';
    $('pause-label').textContent = pauseLabel;
    $('pause-row').querySelectorAll('[data-step]').forEach((b) => b.setAttribute('aria-label', `${pauseLabel}: ${b.dataset.delta === '1' ? 'more' : 'less'}`));
    $('repeat-label').textContent = only ? 'Say the sentence twice' : 'Say the sentence again after the translation';
    $('timeline').innerHTML = timeline({
      thinkingS: only ? 0 : Number($('thinking').value),
      pauseS: Number($('pause').value),
      repeat: repeatTargetCheckbox.checked,
      repeatDelayS: Number($('repeat-delay').value),
      direction: $('direction').value,
      targetName: englishName(targetLangSelect?.value),
      nativeName: englishName(nativeLangSelect?.value),
    });
    const note = $('direction-note');
    note.textContent = $('direction').value === 'target-only' ? 'The translation shows as soon as the sentence ends, without being spoken.' : '';
  }

  // − / + steppers: each step lands on the step's grid, within its range.
  container.querySelectorAll('[data-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const role = btn.dataset.step;
      const input = $(role);
      const inc = Number(input.dataset.inc);
      const grid = Math.round(Number(input.value) / inc + Number(btn.dataset.delta) * 0.51);
      const value = Math.min(Number(input.dataset.max), Math.max(Number(input.dataset.min), Number((grid * inc).toFixed(2))));
      input.value = String(value);
      $(`${role}-out`).textContent = `${formatStep(value, inc)}${input.dataset.unit}`;
      drawTimeline();
    });
  });

  // Shown lines: each field on or off; where they go only once one is on.
  const shownFieldChips = [...container.querySelectorAll('[data-field]')];
  const pressedFields = () => shownFieldChips.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.dataset.field);
  for (const chip of shownFieldChips) {
    chip.addEventListener('click', () => {
      chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
      $('reading-where').classList.toggle('hidden', pressedFields().length === 0);
    });
  }

  // Chips: one pressed per group; the hidden input carries the value.
  container.querySelectorAll('[data-chips]').forEach((group) => {
    const input = group.querySelector('input[type="hidden"]');
    group.addEventListener('click', (event) => {
      const chip = event.target.closest('.chip');
      if (!chip) return;
      for (const c of group.querySelectorAll('.chip')) c.setAttribute('aria-pressed', String(c === chip));
      input.value = chip.dataset.value;
      input.dispatchEvent(new Event('change'));
      drawTimeline();
    });
  });

  // The browser may still be loading voice sets, so the first list can be
  // short or empty; this re-runs as more voices arrive (see
  // onLanguagesChanged) so the pickers fill in without a page reload.
  // `keep` carries the user's current choices across such a refresh.
  // Whether the deck's language had no voice at the last refresh.
  let targetMissing = false;
  const applyLanguages = (languages, keep = null) => {
    const missing = $('target-lang-missing');
    const missingText = $('target-lang-missing-text');
    const resolved = resolveLanguages(languages, { languageHint, deckName: deck.name, prefs, keep });
    targetMissing = resolved.targetMissing;
    // The deck names its language but nothing can speak it: say so, rather than quietly keeping the last
    // deck's language (seen with a Japanese deck on a phone without a Japanese voice).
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

    targetLangSelect.innerHTML = languageOptions(languages, resolved.targetLang);
    nativeLangSelect.innerHTML = languageOptions(languages, resolved.nativeLang);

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
    drawTimeline();
  };

  // Changing the language picks a fresh default voice (whichever comes first)
  // rather than trying to carry over a voice choice made for a different
  // language. Bound once, outside applyLanguages, so a refresh of the lists
  // doesn't stack duplicate listeners; `latest` keeps them on current data.
  let latest = [];
  targetLangSelect.addEventListener('change', () => {
    syncVoicePicker({ langSelect: targetLangSelect, voiceWrap: targetVoiceWrap, voiceSelect: targetVoiceSelect, languages: latest });
    drawTimeline();
  });
  nativeLangSelect.addEventListener('change', () => {
    syncVoicePicker({ langSelect: nativeLangSelect, voiceWrap: nativeVoiceWrap, voiceSelect: nativeVoiceSelect, languages: latest });
    drawTimeline();
  });

  getAvailableLanguages().then((languages) => {
    latest = languages;
    // A deck played before keeps its own languages and voices.
    applyLanguages(
      languages,
      current ? { target: current.targetLang, native: current.nativeLang, targetVoice: current.targetVoiceURI, nativeVoice: current.nativeVoiceURI } : null
    );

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
    $('add-voice').addEventListener('click', () =>
      NativePlayback.installVoice().catch(() => {
        $('target-lang-missing-text').textContent += " Open Android's Settings and search for Text-to-speech to add it.";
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

  $('order').addEventListener('change', () => {
    const random = $('order').value === 'random';
    $('reshuffle').classList.toggle('hidden', !random);
    $('order-note').textContent = random ? 'A shuffle keeps its order and your place until you shuffle again.' : '';
    $('resume-note')?.classList.toggle('hidden', random);
  });
  $('reshuffle').addEventListener('click', () => {
    reshuffle = true;
    $('order-note').textContent = 'A new order, from its first card, once you tap Done.';
  });
  $('start-over-now')?.addEventListener('click', (event) => {
    startOver = true;
    event.currentTarget.textContent = 'From card 1, once you tap Done';
    event.currentTarget.disabled = true;
  });

  repeatTargetCheckbox.addEventListener('change', () => {
    $('repeat-delay-wrap').classList.toggle('hidden', !repeatTargetCheckbox.checked);
    drawTimeline();
  });

  // Recorded audio speed is meaningless once TTS is forced for everything.
  forceTtsCheckbox.addEventListener('change', () => {
    $('deck-rate-wrap').classList.toggle('hidden', forceTtsCheckbox.checked);
  });

  const deckRateInput = $('deck-rate');
  const targetTtsRateInput = $('target-tts-rate');
  const nativeTtsRateInput = $('native-tts-rate');
  const targetPitchInput = $('target-pitch');
  const nativePitchInput = $('native-pitch');

  $('back')?.addEventListener('click', onBack);
  $('check-sound')?.addEventListener('click', () => onCheckSound());
  drawTimeline();

  $('start').addEventListener('click', () => {
    const value = (role) => $(role).value;
    const direction = value('direction');
    const order = value('order');
    const thinkingSeconds = Math.max(0, Number(value('thinking')) || 0);
    const pauseSeconds = Math.max(0, Number(value('pause')) || 0);
    const repeatTarget = repeatTargetCheckbox.checked;
    const repeatDelaySeconds = Math.max(0, Number(value('repeat-delay')) || 0);
    const forceTts = forceTtsCheckbox.checked;
    const shownNow = pressedFields();
    const readingDisplay = shownFieldChips.length
      ? shownNow.length
        ? value('reading-display')
        : defaults.readingDisplay
      : hasReadings
        ? value('reading-display')
        : defaults.readingDisplay;
    const shownBefore = shownFieldChoices.filter((f) => f.on).map((f) => f.name);
    const shownChanged = shownNow.length !== shownBefore.length || shownNow.some((name) => !shownBefore.includes(name));
    const nativeLang = value('native-lang') || undefined;
    const targetLang = value('target-lang') || undefined;
    const targetVoiceURI = value('target-voice') || undefined;
    const nativeVoiceURI = value('native-voice') || undefined;
    const deckAudioRate = Number(deckRateInput.value) || 1;
    const targetTtsRate = Number(targetTtsRateInput.value) || 1;
    const nativeTtsRate = Number(nativeTtsRateInput.value) || 1;
    // 0 is a valid pitch, so no "|| 1" fallback here (a stepper always
    // carries a number anyway).
    const targetPitch = Number(targetPitchInput.value);
    const nativePitch = Number(nativePitchInput.value);

    // A language picker that had no options to show (voices hadn't loaded, or
    // this browser has none) reads back as empty — which must not be mistaken
    // for the user choosing "None" and overwrite a good remembered value.
    // Only an empty pick made against a populated list is a real choice.
    const hadOptions = latest.length > 0;
    const keepOrStored = (picked, key) =>
      picked ?? (hadOptions ? '' : (prefs[key] ?? ''));

    // Remembered as the defaults for the next new deck.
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

    if (hasResumePoint && order === 'sequential' && $('start-over')?.checked) {
      clearResumeCardIndex(deckHash);
    }

    const settings = {
      direction,
      order,
      thinkingMs: direction === 'target-only' ? 0 : thinkingSeconds * 1000,
      pauseMs: pauseSeconds * 1000,
      repeatTarget,
      repeatDelayMs: repeatDelaySeconds * 1000,
      targetLang: targetLang ?? (hadOptions ? undefined : current?.targetLang),
      nativeLang: nativeLang ?? (hadOptions ? undefined : current?.nativeLang),
      targetVoiceURI: targetVoiceURI ?? (hadOptions ? undefined : current?.targetVoiceURI),
      nativeVoiceURI: nativeVoiceURI ?? (hadOptions ? undefined : current?.nativeVoiceURI),
      deckAudioRate,
      targetTtsRate,
      nativeTtsRate,
      targetPitch,
      nativePitch,
      forceTts,
      readingDisplay,
    };
    // A shuffle keeps its seed (its order and place) unless shuffled again; the session makes a new one otherwise.
    if (order === 'random' && shuffleSeed && !reshuffle) settings.shuffleSeed = shuffleSeed;
    if (order === 'random' && reshuffle) settings.startIndex = 0;
    if (startOver) settings.startIndex = 0;
    onStart(settings, shownChanged ? { shown: shownNow } : undefined);
  });
}
