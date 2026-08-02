const LANGUAGES = [
  { code: '', label: 'None / unspecified' },
  { code: 'en-US', label: 'English (US)' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'it-IT', label: 'Italian' },
  { code: 'pt-PT', label: 'Portuguese' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ko-KR', label: 'Korean' },
  { code: 'zh-CN', label: 'Chinese (Mandarin)' },
  { code: 'ru-RU', label: 'Russian' },
];

function languageOptions(selected) {
  return LANGUAGES.map(
    ({ code, label }) => `<option value="${code}" ${code === selected ? 'selected' : ''}>${label}</option>`
  ).join('');
}

export function renderSettings(container, { deck, onStart, onBack }) {
  container.innerHTML = `
    <div class="space-y-6">
      <button data-role="back" class="text-sm text-slate-400 hover:text-slate-200">&larr; Back</button>
      <div>
        <h2 class="text-xl font-semibold">${deck.name}</h2>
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

        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm text-slate-300 mb-1">Target language (TTS)</label>
            <select data-role="target-lang" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
              ${languageOptions('')}
            </select>
          </div>
          <div>
            <label class="block text-sm text-slate-300 mb-1">Native language (TTS)</label>
            <select data-role="native-lang" class="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">
              ${languageOptions('en-US')}
            </select>
          </div>
        </div>
      </div>

      <button data-role="start" class="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-3 font-medium">
        Start session
      </button>
    </div>
  `;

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
    });
  });
}
