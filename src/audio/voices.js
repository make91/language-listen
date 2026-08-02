function uniqueLangs(voices) {
  const seen = new Set();
  for (const voice of voices) {
    if (voice.lang) seen.add(voice.lang);
  }
  return [...seen];
}

function labelForLang(lang) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang);
  } catch {
    return lang;
  }
}

// speechSynthesis.getVoices() is often empty until the browser fires
// voiceschanged (notably Chrome, on first load), so wait for it once
// with a timeout fallback in case a browser never fires the event.
export function getAvailableLanguages() {
  if (!('speechSynthesis' in window)) return Promise.resolve([]);

  const synth = window.speechSynthesis;
  const build = () =>
    uniqueLangs(synth.getVoices())
      .map((code) => ({ code, label: labelForLang(code) }))
      .sort((a, b) => a.label.localeCompare(b.label));

  const existing = build();
  if (existing.length) return Promise.resolve(existing);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      synth.removeEventListener('voiceschanged', finish);
      resolve(build());
    };
    synth.addEventListener('voiceschanged', finish);
    setTimeout(finish, 1000);
  });
}
