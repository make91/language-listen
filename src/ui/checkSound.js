// Card layout (formerly "Check the sound", renamed 2026-12-18: you can't hear anything in it): the field mapping for your own deck, shown as what you
// will see and hear. One real card as a sequence of slots: the first side and
// the second, each with its text and its sound, then the lines shown but not
// spoken; change a slot's field, step through cards to check. Text and sound
// are apart because a deck may keep them in different fields (the Swedish _22
// deck: the sentence's text in "translation", its recording in "Front"). Seen once per deck; afterwards Tuning → Card layout and the deck menu open it.
// Ready-made decks skip it: their layout is known.
import { escapeHtml } from './escapeHtml.js';
import { SEP } from './sep.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { initialMapping, saveFieldMapping } from '../anki/fieldMappingStore.js';
import { previewText } from '../anki/parser.js';

// Audio-bearing fields not already covered by front/back (those carry their own [sound:] tags).
function audioCandidates(model, mapping) {
  return model.fieldHasAudio.map((has, i) => (has && i !== mapping.front && i !== mapping.back ? i : -1)).filter((i) => i >= 0);
}

function fieldSelect(role, model, selected, label) {
  const options = model.fieldNames.map((name, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${escapeHtml(name)}</option>`).join('');
  return `<select data-role="${role}" aria-label="${label}" class="field w-auto max-w-[60%] py-1 text-sm font-semibold">${options}</select>`;
}

// One row of a side: "Text" or "Sound" and what goes there.
function part(label, content) {
  return `<div class="flex items-center justify-between gap-2 min-h-9"><span class="text-sm font-semibold muted">${label}</span>${content}</div>`;
}

function textOrEmpty(text) {
  return text ? escapeHtml(text) : '<span class="muted italic">empty on this card</span>';
}

// inspection: from inspectApkg. onConfirm(overrides: Map<modelId, mapping>).
// confirmLabel: "Start listening" the first time; "Done" from Tuning.
export function openCheckSound(inspection, { onConfirm, confirmLabel = 'Start listening', onClose = null }) {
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
        // A field with text on some card (of the first 40): a recording-only field has nothing to show.
        const hasTextAt = (i) => notes.slice(0, 40).some((note) => previewText(note.fields[i] ?? ''));
        const candidates = audioCandidates(model, mapping);
        if (mapping.audioOnly.some((i) => !candidates.includes(i))) mapping.audioOnly = candidates.slice(0, 1);
        // The first side's sound: its text field's own recording when it has
        // one; else a recording from another field, or the voice, picked here
        // when the deck has recordings to pick from.
        function frontSound() {
          if (model.fieldHasAudio[mapping.front]) return '<span class="text-sm">Its own recording</span>';
          if (!candidates.length) return '<span class="text-sm">Read by the voice</span>';
          const chosen = mapping.audioOnly[0] ?? -1;
          const options = [
            ...candidates.map((i) => `<option value="${i}" ${i === chosen ? 'selected' : ''}>Recording in ${escapeHtml(model.fieldNames[i])}</option>`),
            `<option value="-1" ${chosen < 0 ? 'selected' : ''}>Read by the voice</option>`,
          ].join('');
          return `<select data-role="audio" class="field w-auto max-w-[60%] py-1 text-sm font-semibold" aria-label="Sound of the first side">${options}</select>`;
        }

        body.innerHTML = `
          <div class="space-y-4 pb-4">
            <div class="flex items-center justify-between gap-3">
              <h2 class="font-display text-2xl">Card layout</h2>
              <button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
            </div>
            <p class="muted">${escapeHtml(deckName)}${SEP}${cardCount.toLocaleString('en-US')} card${cardCount === 1 ? '' : 's'}. We guessed which field is which. Change a slot if it's wrong.</p>

            ${
              models.length > 1
                ? `<div class="flex flex-wrap gap-2" role="group" aria-label="Note type">${models
                    .map((m, i) => `<button class="chip" data-role="model" data-index="${i}" aria-pressed="${i === modelAt}">${escapeHtml(m.name)}</button>`)
                    .join('')}</div>`
                : ''
            }

            <ol class="space-y-3">
              <li class="rounded-2xl bg-sf border border-line p-4 space-y-2">
                <span class="label">1${SEP}First</span>
                <p data-role="front-text" class="card-text text-xl">${textOrEmpty(text(mapping.front))}</p>
                ${part('Text', fieldSelect('front', model, mapping.front, 'Text of the first side'))}
                ${part('Sound', frontSound())}
              </li>
              <li class="text-sm muted pl-4">… time to think</li>
              <li class="rounded-2xl bg-sf border border-line p-4 space-y-2">
                <span class="label">2${SEP}Second</span>
                <p data-role="back-text" class="card-text text-lg">${textOrEmpty(text(mapping.back))}</p>
                ${part('Text', fieldSelect('back', model, mapping.back, 'Text of the second side'))}
                ${part('Sound', `<span class="text-sm">${model.fieldHasAudio[mapping.back] ? 'Its own recording' : 'Read by the voice'}</span>`)}
              </li>
              <li class="rounded-2xl border-2 border-dashed border-line p-4 space-y-2">
                <div class="flex items-center gap-2">${icon('eye', 'w-5 h-5')}<span class="label">Shown, not spoken</span></div>
                <div class="space-y-1">
                  ${model.fieldNames
                    .map((name, i) =>
                      i === mapping.front || i === mapping.back || !hasTextAt(i)
                        ? ''
                        : `<label class="flex items-start gap-2 min-h-12 py-2.5">
                            <input type="checkbox" data-role="shown" value="${i}" class="mt-1 accent-[var(--c-pet)]" ${mapping.shown.includes(i) ? 'checked' : ''} />
                            <span class="min-w-0"><span class="font-semibold">${escapeHtml(name)}</span> <span class="muted break-words">${escapeHtml(text(i)) || '—'}</span></span>
                          </label>`
                    )
                    .join('')}
                </div>
              </li>
            </ol>

            <div class="flex items-center justify-between gap-2">
              <button data-role="prev" class="icon-btn" aria-label="Previous card" ${noteAt === 0 ? 'disabled' : ''}>${icon('back', 'w-6 h-6')}</button>
              <span class="text-sm font-semibold">Card ${noteAt + 1} of ${notes.length.toLocaleString('en-US')}${models.length > 1 ? `${SEP}${escapeHtml(model.name)}` : ''}</span>
              <button data-role="next" class="icon-btn" aria-label="Next card" ${noteAt >= notes.length - 1 ? 'disabled' : ''}>${icon('chevron', 'w-6 h-6')}</button>
            </div>
          </div>
          <div class="sticky mt-auto -mx-4 bg-sf border-t border-line px-4 pt-3" style="bottom: calc(-1rem - var(--safe-bottom)); margin-bottom: calc(-1rem - var(--safe-bottom)); padding-bottom: calc(1rem + var(--safe-bottom))">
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
          const before = mapping.front;
          mapping.front = Number(e.target.value);
          mapping.shown = mapping.shown.filter((i) => i !== mapping.front);
          // The text moved off a field with a recording (the _22 deck's Front):
          // that recording stays the first side's sound.
          if (model.fieldHasAudio[before] && !model.fieldHasAudio[mapping.front] && before !== mapping.back) mapping.audioOnly = [before];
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
          const i = Number(e.target.value);
          mapping.audioOnly = i >= 0 ? [i] : [];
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
    { full: true, label: 'Card layout', onClose }
  );
}
