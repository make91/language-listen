export function speak(text, lang) {
  return new Promise((resolve, reject) => {
    if (!text || !('speechSynthesis' in window)) {
      resolve();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    if (lang) utterance.lang = lang;
    utterance.onend = () => resolve();
    utterance.onerror = (event) => {
      if (event.error === 'canceled' || event.error === 'interrupted') {
        reject(new DOMException('Aborted', 'AbortError'));
      } else {
        reject(new Error(event.error || 'Speech synthesis failed'));
      }
    };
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
