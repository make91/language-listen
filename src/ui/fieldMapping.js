import { escapeHtml } from './escapeHtml.js';
import { loadFieldMapping, saveFieldMapping } from '../anki/fieldMappingStore.js';
import { shownFields } from '../anki/parser.js';

function truncateForOption(text, max = 28) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function fieldOptions(model, selectedIndex) {
  return model.fieldNames
    .map((name, index) => {
      const sample = model.fieldSamples[index];
      const audioTag = model.fieldHasAudio[index] ? '🔊 ' : '';
      const label = sample ? `${audioTag}${name} — "${truncateForOption(sample)}"` : `${audioTag}${name}`;
      return `<option value="${index}" ${index === selectedIndex ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
}

// Options limited to a specific set of field indices (used for the extra-audio
// picker, which should only ever offer fields that actually contain audio).
function optionsForIndices(model, indices, selectedIndex) {
  return indices
    .map((index) => {
      const sample = model.fieldSamples[index];
      const label = sample ? `🔊 ${model.fieldNames[index]} — "${truncateForOption(sample)}"` : `🔊 ${model.fieldNames[index]}`;
      return `<option value="${index}" ${index === selectedIndex ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
}

// The shown-never-spoken picker: a checkbox per field, so a deck can show
// its romaji and its New words both.
function shownCheckboxes(model, shownIndices) {
  return model.fieldNames
    .map((name, index) => {
      const sample = model.fieldSamples[index];
      const label = sample ? `${name} — "${truncateForOption(sample)}"` : name;
      return `
        <label class="flex items-start gap-2 text-sm text-slate-300">
          <input type="checkbox" data-role="shown" value="${index}" class="mt-1" ${shownIndices.includes(index) ? 'checked' : ''} />
          <span class="min-w-0 break-words">${escapeHtml(label)}</span>
        </label>`;
    })
    .join('');
}

function previewOrEmpty(text) {
  return text ? escapeHtml(text) : '<span class="italic text-slate-600">empty</span>';
}

// Audio-bearing fields not already covered by the current front/back choice
// (those pick up their own inline [sound:] tags automatically either way).
function audioCandidates(model, frontIndex, backIndex) {
  return model.fieldHasAudio
    .map((has, index) => (has && index !== frontIndex && index !== backIndex ? index : -1))
    .filter((index) => index !== -1);
}

function renderModelCard(model, modelIndex, initialFront, initialBack, initialShown) {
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
            ${fieldOptions(model, initialFront)}
          </select>
          <p data-role="front-preview" class="mt-1 text-xs text-slate-500 truncate">${previewOrEmpty(model.fieldSamples[initialFront])}</p>
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Native (back)</label>
          <select data-role="back" class="w-full rounded-lg bg-slate-800 border border-slate-700 px-2 py-1.5 text-sm">
            ${fieldOptions(model, initialBack)}
          </select>
          <p data-role="back-preview" class="mt-1 text-xs text-slate-500 truncate">${previewOrEmpty(model.fieldSamples[initialBack])}</p>
        </div>
      </div>

      <fieldset>
        <legend class="block text-xs text-slate-400 mb-1">Also shown under the sentence, never spoken — e.g. romaji, pinyin, new words</legend>
        <div class="space-y-1">
          ${shownCheckboxes(model, initialShown)}
        </div>
      </fieldset>

      <div data-role="audio-section"></div>
    </div>
  `;
}

export function renderFieldMapping(container, { inspection, onConfirm, onBack }) {
  const { deckName, models, deckHash } = inspection;
  const savedMappings = models.map((model) => loadFieldMapping(deckHash, model.id));

  container.innerHTML = `
    <div class="space-y-6">
      <button data-role="nav-back" class="text-sm text-slate-400 hover:text-slate-200">&larr; Back</button>
      <div>
        <h2 class="text-xl font-semibold truncate">${escapeHtml(deckName)}</h2>
        <p class="text-sm text-slate-400">
          Anki decks name fields freely, so this is a best guess. Confirm or fix which field
          is which before we build your deck.
        </p>
      </div>

      <div class="space-y-4">
        ${models
          .map((model, index) =>
            renderModelCard(
              model,
              index,
              savedMappings[index]?.front ?? model.guessFront,
              savedMappings[index]?.back ?? model.guessBack,
              savedMappings[index] ? shownFields(savedMappings[index]) : model.guessReading >= 0 ? [model.guessReading] : []
            )
          )
          .join('')}
      </div>

      <button data-role="continue" class="w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 py-3 font-medium">
        Continue
      </button>
    </div>
  `;

  container.querySelector('[data-role="nav-back"]').addEventListener('click', onBack);

  container.querySelectorAll('[data-model-index]').forEach((el) => {
    const modelIndex = Number(el.dataset.modelIndex);
    const model = models[modelIndex];
    const saved = savedMappings[modelIndex];
    const frontSelect = el.querySelector('[data-role="front"]');
    const backSelect = el.querySelector('[data-role="back"]');
    const frontPreview = el.querySelector('[data-role="front-preview"]');
    const backPreview = el.querySelector('[data-role="back-preview"]');
    const audioSection = el.querySelector('[data-role="audio-section"]');

    // Once the user picks an extra audio field themselves (or one was
    // already saved from a previous visit), keep respecting it (as long as
    // it's still a valid candidate) instead of overriding it every time
    // front/back changes.
    let audioTouchedByUser = Boolean(saved);
    let chosenAudioIndex = saved?.audioOnly?.[0] ?? null;

    function renderAudioSection() {
      const candidates = audioCandidates(model, Number(frontSelect.value), Number(backSelect.value));

      if (candidates.length === 0) {
        audioSection.innerHTML = '';
        chosenAudioIndex = null;
        el.dataset.audioIndex = '';
        return;
      }

      if (candidates.length === 1) {
        chosenAudioIndex = candidates[0];
        el.dataset.audioIndex = String(chosenAudioIndex);
        audioSection.innerHTML = `
          <p class="text-xs text-slate-400">
            🔊 Also including audio from <span class="text-slate-200">${escapeHtml(model.fieldNames[chosenAudioIndex])}</span>
          </p>
        `;
        return;
      }

      // Multiple candidates: only then does the user need to choose. Keep
      // their previous pick if it's still one of the current candidates.
      const preferred = audioTouchedByUser && candidates.includes(chosenAudioIndex) ? chosenAudioIndex : candidates[0];
      chosenAudioIndex = preferred;
      el.dataset.audioIndex = String(chosenAudioIndex);
      audioSection.innerHTML = `
        <label class="block text-xs text-slate-400 mb-1">This deck has audio in multiple fields — which one?</label>
        <select data-role="audio" class="w-full rounded-lg bg-slate-800 border border-slate-700 px-2 py-1.5 text-sm">
          ${optionsForIndices(model, candidates, preferred)}
        </select>
      `;
      audioSection.querySelector('[data-role="audio"]').addEventListener('change', (event) => {
        audioTouchedByUser = true;
        chosenAudioIndex = Number(event.target.value);
        el.dataset.audioIndex = String(chosenAudioIndex);
      });
    }

    frontSelect.addEventListener('change', () => {
      frontPreview.innerHTML = previewOrEmpty(model.fieldSamples[Number(frontSelect.value)]);
      renderAudioSection();
    });
    backSelect.addEventListener('change', () => {
      backPreview.innerHTML = previewOrEmpty(model.fieldSamples[Number(backSelect.value)]);
      renderAudioSection();
    });

    renderAudioSection();
  });

  container.querySelector('[data-role="continue"]').addEventListener('click', () => {
    const overrides = new Map();
    container.querySelectorAll('[data-model-index]').forEach((el) => {
      const model = models[Number(el.dataset.modelIndex)];
      const front = Number(el.querySelector('[data-role="front"]').value);
      const back = Number(el.querySelector('[data-role="back"]').value);
      const audioValue = el.dataset.audioIndex;
      const shown = [...el.querySelectorAll('[data-role="shown"]:checked')].map((box) => Number(box.value));
      const mapping = { front, back, audioOnly: audioValue ? [Number(audioValue)] : [], shown };
      saveFieldMapping(deckHash, model.id, mapping);
      overrides.set(model.id, mapping);
    });
    onConfirm(overrides);
  });
}
