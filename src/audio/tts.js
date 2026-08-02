// Some devices report speechSynthesis as supported but have no voice
// installed at all (seen on Android phones with no TTS engine configured).
// In that case some browsers fire neither onend nor onerror, so a card with
// no deck audio would hang the session forever waiting on this promise.
// Never reject and always give up after a timeout so a broken/absent voice
// can't get an entire session stuck on one card.
const SPEECH_TIMEOUT_MS = 10_000;

export function speak(text, lang) {
  if (!text || !('speechSynthesis' in window)) return Promise.resolve();

  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    if (lang) utterance.lang = lang;

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve();
    };

    utterance.onend = finish;
    utterance.onerror = (event) => {
      if (event.error !== 'canceled' && event.error !== 'interrupted') {
        console.warn('Anki Stream: text-to-speech failed, skipping.', event.error);
      }
      finish();
    };

    const timeoutId = setTimeout(finish, SPEECH_TIMEOUT_MS);
    // A defensive cancel() right before speaking: Chromium on Android has
    // been reported to leave the speech queue in a stuck state after a
    // background interval, and clearing it first avoids inheriting that.
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  });
}

export function cancelSpeech() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

export function pauseSpeech() {
  if ('speechSynthesis' in window) window.speechSynthesis.pause();
}

export function resumeSpeech() {
  if ('speechSynthesis' in window) window.speechSynthesis.resume();
}
