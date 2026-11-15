// A card's reading (romaji, pinyin…) shows under the target-language line:
// the prompt, unless the direction is native → target, where the target is
// the answer. It is never spoken.

export function readingLine(settings) {
  return settings.direction === 'native-to-target' ? 'answer' : 'prompt';
}

// 'with-sentence' (the default): whenever the target sentence itself is on
// screen. 'with-answer': only once the answer is revealed. 'off': never.
export function readingVisible(settings, phase) {
  const mode = settings.readingDisplay ?? 'with-sentence';
  if (mode === 'off') return false;
  if (mode === 'with-answer') return phase === 'answer';
  return readingLine(settings) === 'prompt' || phase === 'answer';
}

// In Browse, a reading that waits for the answer is hidden exactly like the
// translation; one shown with the sentence never is (unless the sentence is
// itself the hidden answer).
export function readingHidesWithTranslation(settings) {
  return settings.readingDisplay === 'with-answer' || readingLine(settings) === 'answer';
}
