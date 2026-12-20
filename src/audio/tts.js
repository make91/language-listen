// Some devices report speechSynthesis as supported but have no voice
// installed at all (seen on Android phones with no TTS engine configured).
// In that case some browsers fire neither onend nor onerror, so a card with
// no deck audio would hang the session forever waiting on this promise.
// Never reject and always give up after a timeout so a broken/absent voice
// can't get an entire session stuck on one card.
const SPEECH_TIMEOUT_MS = 10_000;

export function speak(text, lang, voiceURI, rate, pitch, volume = 1) {
  if (!text || !('speechSynthesis' in window)) return Promise.resolve();

  return new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    if (lang) utterance.lang = lang;
    if (rate) utterance.rate = rate;
    // 0 is a valid (if extreme) pitch, so check for absence rather than falsiness.
    if (pitch !== undefined) utterance.pitch = pitch;
    utterance.volume = volume;
    // Resolved by voiceURI at speak-time (not stored ahead of time) so a
    // voice that's disappeared since the user picked it (e.g. a voice pack
    // update) just falls back to the browser's default for `lang` instead
    // of erroring.
    const voice = voiceURI && window.speechSynthesis.getVoices().find((v) => v.voiceURI === voiceURI);
    if (voice) utterance.voice = voice;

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
        console.warn('Language Listen: text-to-speech failed, skipping.', event.error);
      }
      finish();
    };

    const timeoutId = setTimeout(finish, SPEECH_TIMEOUT_MS);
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
