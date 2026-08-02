import { escapeHtml } from './escapeHtml.js';

function fieldOptions(fieldNames, selectedIndex) {
  return fieldNames
    .map((name, index) => `<option value="${index}" ${index === selectedIndex ? 'selected' : ''}>${escapeHtml(name)}</option>`)
    .join('');
}

function previewOrEmpty(text) {
  return text ? escapeHtml(text) : '<span class="italic text-slate-600">empty</span>';
}

function renderModelCard(model, modelIndex) {
  return `
    <div class="rounded-xl bg-slate-900 border border-slate-800 p-4 space-y-3" data-model-index="${modelIndex}">
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="font-medium truncate">${escapeHtml(model.name)}</h3>
        <span class="text-xs text-slate-500 whitespace-nowrap">${model.noteCount} card${model.noteCount === 1 ? '' : 's'}</span>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-xs text-slate-400 mb-1">Target (front)</label>
          <select data-role="front" class="w-full rounded-lg bg-slate-800 border border-slate-700 px-2 py-1.5 text-sm">
            ${fieldOptions(model.fieldNames, model.guessFront)}
          </select>
          <p class="mt-1 text-xs text-slate-500 truncate">${previewOrEmpty(model.sampleFront)}</p>
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Native (back)</label>
          <select data-role="back" class="w-full rounded-lg bg-slate-800 border border-slate-700 px-2 py-1.5 text-sm">
            ${fieldOptions(model.fieldNames, model.guessBack)}
          </select>
          <p class="mt-1 text-xs text-slate-500 truncate">${previewOrEmpty(model.sampleBack)}</p>
        </div>
      </div>

      <div>
        <label class="block text-xs text-slate-400 mb-1">Extra audio field (optional)</label>
        <select data-role="audio" class="w-full rounded-lg bg-slate-800 border border-slate-700 px-2 py-1.5 text-sm">
          <option value="">None (use inline [sound:] tags only)</option>
          ${fieldOptions(model.fieldNames, model.guessAudioOnly[0] ?? -1)}
        </select>
      </div>
    </div>
  `;
}

export function renderFieldMapping(container, { inspection, onConfirm, onBack }) {
  const { deckName, models } = inspection;

  container.innerHTML = `
    <div class="space-y-6">
      <button data-role="back" class="text-sm text-slate-400 hover:text-slate-200">&larr; Back</button>
      <div>
        <h2 class="text-xl font-semibold truncate">${escapeHtml(deckName)}</h2>
        <p class="text-sm text-slate-400">
          Anki decks name fields freely, so this is a best guess. Confirm or fix which field
          is which before we build your deck.
        </p>
      </div>

      <div class="space-y-4">
        ${models.map(renderModelCard).join('')}
      </div>

      <button data-role="continue" class="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-3 font-medium">
        Continue
      </button>
    </div>
  `;

  container.querySelector('[data-role="back"]').addEventListener('click', onBack);

  container.querySelector('[data-role="continue"]').addEventListener('click', () => {
    const overrides = new Map();
    container.querySelectorAll('[data-model-index]').forEach((el) => {
      const model = models[Number(el.dataset.modelIndex)];
      const front = Number(el.querySelector('[data-role="front"]').value);
      const back = Number(el.querySelector('[data-role="back"]').value);
      const audioValue = el.querySelector('[data-role="audio"]').value;
      overrides.set(model.id, { front, back, audioOnly: audioValue === '' ? [] : [Number(audioValue)] });
    });
    onConfirm(overrides);
  });
}
