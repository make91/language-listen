// Check the sound: the field mapping for your own deck, shown as what you
// will hear. One real card as a sequence of slots (spoken first, spoken
// second, shown but not spoken); tap a slot's field to change it, step through
// cards to check. Seen once per deck; afterwards Tuning → Card layout opens it.
// Ready-made decks skip it: their layout is known.
import { escapeHtml } from './escapeHtml.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { loadFieldMapping, saveFieldMapping } from '../anki/fieldMappingStore.js';
import { shownFields, previewText } from '../anki/parser.js';

function initialMapping(deckHash, model) {
  const saved = loadFieldMapping(deckHash, model.id);
  if (saved) return { front: saved.front, back: saved.back, audioOnly: [...(saved.audioOnly ?? [])], shown: [...shownFields(saved)] };
  return { front: model.guessFront, back: model.guessBack, audioOnly: [...model.guessAudioOnly], shown: model.guessReading >= 0 ? [model.guessReading] : [] };
}

// Audio-bearing fields not already covered by front/back (those carry their own [sound:] tags).
function audioCandidates(model, mapping) {
  return model.fieldHasAudio.map((has, i) => (has && i !== mapping.front && i !== mapping.back ? i : -1)).filter((i) => i >= 0);
}

function fieldSelect(role, model, selected, { none = false } = {}) {
  const options = model.fieldNames
    .map((name, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${model.fieldHasAudio[i] ? '🔊 ' : ''}${escapeHtml(name)}</option>`)
    .join('');
  return `<select data-role="${role}" class="field w-auto max-w-[55%] py-1 text-sm font-semibold">${none ? `<option value="-1" ${selected < 0 ? 'selected' : ''}>Nothing</option>` : ''}${options}</select>`;
}

function textOrEmpty(text) {
  return text ? escapeHtml(text) : '<span class="muted italic">empty on this card</span>';
}

// inspection: from inspectApkg. onConfirm(overrides: Map<modelId, mapping>).
// confirmLabel: "Sounds right, start" the first time; "Done" from Tuning.
export function openCheckSound(inspection, { onConfirm, confirmLabel = 'Sounds right, start', onClose = null }) {
  const { deckName, models, deckHash, notesByModel } = inspection;
  const mappings = models.map((model) => initialMapping(deckHash, model));
  const cardCount = models.reduce((sum, m) => sum + m.noteCount, 0);
  let modelAt = 0;
  let noteAt = 0;

  return openSheet(
    (body, close) => {
      function draw() {
        const model = models[modelAt];
        const mapping = mappings[modelAt];
        const notes = notesByModel.get(model.id) ?? [];
        const fields = notes[noteAt]?.fields ?? [];
        const text = (i) => (i >= 0 ? previewText(fields[i] ?? '') : '');
        const hasSound = (i) => /\[sound:/.test(fields[i] ?? '');
        const candidates = audioCandidates(model, mapping);
        if (mapping.audioOnly.some((i) => !candidates.includes(i))) mapping.audioOnly = candidates.slice(0, 1);

        body.innerHTML = `
          <div class="space-y-4 pb-28">
            <div class="flex items-center justify-between gap-3">
              <h2 class="font-display text-2xl">Check the sound</h2>
              <button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
            </div>
            <p class="muted">${escapeHtml(deckName)} · ${cardCount.toLocaleString('en-US')} card${cardCount === 1 ? '' : 's'}. We guessed which field is which. Change a slot if it's wrong.</p>

            ${
              models.length > 1
                ? `<div class="flex flex-wrap gap-2" role="group" aria-label="Note type">${models
                    .map((m, i) => `<button class="chip" data-role="model" data-index="${i}" aria-pressed="${i === modelAt}">${escapeHtml(m.name)}</button>`)
                    .join('')}</div>`
                : ''
            }

            <ol class="space-y-3">
              <li class="rounded-2xl bg-sf border border-line p-4 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="label">1 · Spoken first</span>
                  ${fieldSelect('front', model, mapping.front)}
                </div>
                <p data-role="front-text" class="card-text text-xl">${textOrEmpty(text(mapping.front))}</p>
                <p class="text-xs muted">${hasSound(mapping.front) ? 'Plays the deck’s own recording' : 'Read by the voice you pick in Tuning'}</p>
              </li>
              <li class="text-sm muted pl-4">… time to think</li>
              <li class="rounded-2xl bg-sf border border-line p-4 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="label">2 · Spoken second</span>
                  ${fieldSelect('back', model, mapping.back)}
                </div>
                <p data-role="back-text" class="card-text text-lg">${textOrEmpty(text(mapping.back))}</p>
              </li>
              <li class="rounded-2xl border-2 border-dashed border-line p-4 space-y-2">
                <div class="flex items-center gap-2">${icon('eye', 'w-5 h-5')}<span class="label">Shown, not spoken</span></div>
                <div class="space-y-1">
                  ${model.fieldNames
                    .map((name, i) =>
                      i === mapping.front || i === mapping.back
                        ? ''
                        : `<label class="flex items-start gap-2">
                            <input type="checkbox" data-role="shown" value="${i}" class="mt-1.5 accent-[var(--c-pet)]" ${mapping.shown.includes(i) ? 'checked' : ''} />
                            <span class="min-w-0"><span class="font-semibold">${escapeHtml(name)}</span> <span class="muted break-words">${escapeHtml(text(i)) || '—'}</span></span>
                          </label>`
                    )
                    .join('')}
                </div>
              </li>
              ${
                candidates.length > 1
                  ? `<li class="rounded-2xl bg-sf border border-line p-4 space-y-2">
                      <label class="label" for="cs-audio">Recording to play with the first side</label>
                      <select id="cs-audio" data-role="audio" class="field">${candidates
                        .map((i) => `<option value="${i}" ${mapping.audioOnly[0] === i ? 'selected' : ''}>🔊 ${escapeHtml(model.fieldNames[i])}</option>`)
                        .join('')}</select>
                    </li>`
                  : candidates.length === 1
                    ? `<li class="text-sm muted">🔊 Also plays the recording in <b class="text-ink">${escapeHtml(model.fieldNames[candidates[0]])}</b></li>`
                    : ''
              }
            </ol>

            <div class="flex items-center justify-between gap-2">
              <button data-role="prev" class="icon-btn" aria-label="Previous card" ${noteAt === 0 ? 'disabled' : ''}>${icon('back', 'w-6 h-6')}</button>
              <span class="text-sm font-semibold">Card ${noteAt + 1} of ${notes.length.toLocaleString('en-US')}${models.length > 1 ? ` · ${escapeHtml(model.name)}` : ''}</span>
              <button data-role="next" class="icon-btn" aria-label="Next card" ${noteAt >= notes.length - 1 ? 'disabled' : ''}>${icon('chevron', 'w-6 h-6')}</button>
            </div>
          </div>
          <div class="fixed bottom-0 left-0 right-0 bg-sf border-t border-line p-4 pb-[calc(1rem+var(--safe-bottom))]">
            <button data-role="confirm" class="btn w-full max-w-lg mx-auto">${icon('play', 'w-5 h-5')}${escapeHtml(confirmLabel)}</button>
          </div>`;

        const $ = (role) => body.querySelector(`[data-role="${role}"]`);
        $('close').addEventListener('click', close);
        body.querySelectorAll('[data-role="model"]').forEach((chip) =>
          chip.addEventListener('click', () => {
            modelAt = Number(chip.dataset.index);
            noteAt = 0;
            draw();
          })
        );
        $('front').addEventListener('change', (e) => {
          mapping.front = Number(e.target.value);
          mapping.shown = mapping.shown.filter((i) => i !== mapping.front);
          draw();
        });
        $('back').addEventListener('change', (e) => {
          mapping.back = Number(e.target.value);
          mapping.shown = mapping.shown.filter((i) => i !== mapping.back);
          draw();
        });
        body.querySelectorAll('[data-role="shown"]').forEach((box) =>
          box.addEventListener('change', () => {
            mapping.shown = [...body.querySelectorAll('[data-role="shown"]:checked')].map((b) => Number(b.value));
          })
        );
        $('audio')?.addEventListener('change', (e) => {
          mapping.audioOnly = [Number(e.target.value)];
        });
        $('prev').addEventListener('click', () => {
          noteAt = Math.max(0, noteAt - 1);
          draw();
        });
        $('next').addEventListener('click', () => {
          noteAt = Math.min(notes.length - 1, noteAt + 1);
          draw();
        });
        $('confirm').addEventListener('click', () => {
          const overrides = new Map();
          models.forEach((model, i) => {
            const m = mappings[i];
            const mapping = { front: m.front, back: m.back, audioOnly: m.audioOnly, shown: m.shown.filter((s) => s !== m.front && s !== m.back) };
            saveFieldMapping(deckHash, model.id, mapping);
            overrides.set(model.id, mapping);
          });
          close();
          onConfirm(overrides);
        });
      }
      draw();
    },
    { full: true, label: 'Check the sound', onClose }
  );
}
