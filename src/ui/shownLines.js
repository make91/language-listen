// The lines a card can show without speaking them (New words, Romaji…), for
// Tuning: which of the deck's fields can be one, which are on, and the field
// layout with a new choice. Works the same for ready-made decks (whose layout
// otherwise never changes) and your own (where Check the sound sets the rest).
import { initialMapping } from '../anki/fieldMappingStore.js';

// The mapping in use for each model: the session's, else the saved or guessed one.
function mappingFor(inspection, overrides, model) {
  return overrides?.get(model.id) ?? initialMapping(inspection.deckHash, model);
}

// Field indices of a model that could be shown: not spoken, not audio, and
// not the same on every card (the packs' Language Code: it says nothing).
function candidates(inspection, model, mapping) {
  const notes = inspection.notesByModel.get(model.id) ?? [];
  return model.fieldNames
    .map((_, i) => i)
    .filter((i) => i !== mapping.front && i !== mapping.back && !mapping.audioOnly.includes(i) && !model.fieldHasAudio[i])
    .filter((i) => {
      const first = notes[0]?.fields[i] ?? '';
      return notes.some((note) => (note.fields[i] ?? '') !== first);
    });
}

// {fields: [{name, on}]}, one entry per field name across the deck's models.
export function shownLineChoices(inspection, overrides) {
  const byName = new Map();
  for (const model of inspection.models) {
    const mapping = mappingFor(inspection, overrides, model);
    for (const i of candidates(inspection, model, mapping)) {
      const name = model.fieldNames[i];
      byName.set(name, (byName.get(name) ?? false) || mapping.shown.includes(i));
    }
  }
  return { fields: [...byName].map(([name, on]) => ({ name, on })) };
}

// The deck's field layout with exactly the named fields shown.
export function withShownLines(inspection, overrides, names) {
  const result = new Map();
  for (const model of inspection.models) {
    const mapping = mappingFor(inspection, overrides, model);
    const shown = candidates(inspection, model, mapping).filter((i) => names.includes(model.fieldNames[i]));
    result.set(model.id, { front: mapping.front, back: mapping.back, audioOnly: [...mapping.audioOnly], shown });
  }
  return result;
}
