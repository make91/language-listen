import { getAvailableLanguages } from '../audio/voices.js';
import { escapeHtml } from './escapeHtml.js';

const UNSPECIFIED = { code: '', label: 'None / unspecified' };

function languageOptions(languages, selected) {
  return [UNSPECIFIED, ...languages]
    .map(({ code, label }) => `<option value="${code}" ${code === selected ? 'selected' : ''}>${label}</option>`)
    .join('');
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

export function renderSettings(container, { deck, onStart, onBack }) {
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
            <option value="target-to-native">Target language &rarr; Native language</option>
            <option value="native-to-target">Native language &rarr; Target language</option>
          </select>
        </div>

        <div>
          <label class="block text-sm text-slate-300 mb-1">Order</label>
          <select data-role="order" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
            <option value="sequential">Sequential</option>
            <option value="random">Random</option>
          </select>
        </div>

        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm text-slate-300 mb-1">Thinking time (s)</label>
            <input data-role="thinking" type="number" min="0" step="0.5" value="3" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2" />
          </div>
          <div>
            <label class="block text-sm text-slate-300 mb-1">Pause after answer (s)</label>
            <input data-role="pause" type="number" min="0" step="0.5" value="1.5" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2" />
          </div>
        </div>

        <div>
          <label class="block text-sm text-slate-300 mb-1">Repetitions per card</label>
          <input data-role="repetitions" type="number" min="1" step="1" value="1" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2" />
        </div>

        <label class="flex items-center gap-2 text-sm text-slate-300">
          <input data-role="force-tts" type="checkbox" class="rounded border-slate-700 bg-slate-900" />
          Always use text-to-speech (ignore this deck's recorded audio)
        </label>

        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm text-slate-300 mb-1">Target language (TTS)</label>
            <select data-role="target-lang" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
              <option value="">Loading voices…</option>
            </select>
          </div>
          <div>
            <label class="block text-sm text-slate-300 mb-1">Native language (TTS)</label>
            <select data-role="native-lang" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
              <option value="">Loading voices…</option>
            </select>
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

  getAvailableLanguages().then((languages) => {
    targetLangSelect.innerHTML = languageOptions(languages, '');
    nativeLangSelect.innerHTML = languageOptions(languages, guessDefaultLang(languages));
  });

  container.querySelector('[data-role="back"]').addEventListener('click', onBack);

  container.querySelector('[data-role="start"]').addEventListener('click', () => {
    const value = (role) => container.querySelector(`[data-role="${role}"]`).value;
    onStart({
      direction: value('direction'),
      order: value('order'),
      thinkingMs: Math.max(0, Number(value('thinking')) * 1000),
      pauseMs: Math.max(0, Number(value('pause')) * 1000),
      repetitions: Math.max(1, Number(value('repetitions')) || 1),
      targetLang: value('target-lang') || undefined,
      nativeLang: value('native-lang') || undefined,
      forceTts: container.querySelector('[data-role="force-tts"]').checked,
    });
  });
}
