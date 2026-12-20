// A card's reading (romaji, pinyin…) shows under the target-language line:
// the prompt, unless the direction is native → target, where the target is
// the answer. It is never spoken.

export function readingLine(settings) {
  return settings.direction === 'native-to-target' ? 'answer' : 'prompt';
}

// The card's phases: 'prompt', 'think', 'answer', 'rest'. The translation is
// on screen from 'answer' on, matching when it is spoken.
export function isRevealed(phase) {
  return phase === 'answer' || phase === 'rest';
}

// 'with-sentence' (the default): whenever the target sentence itself is on
// screen. 'with-answer': only once the answer is revealed. 'off': never.
export function readingVisible(settings, phase) {
  const mode = settings.readingDisplay ?? 'with-sentence';
  if (mode === 'off') return false;
  if (mode === 'with-answer') return isRevealed(phase);
  return readingLine(settings) === 'prompt' || isRevealed(phase);
}

// In Browse, a reading that waits for the answer is hidden exactly like the
// translation; one shown with the sentence never is (unless the sentence is
// itself the hidden answer).
export function readingHidesWithTranslation(settings) {
  return settings.readingDisplay === 'with-answer' || readingLine(settings) === 'answer';
}
