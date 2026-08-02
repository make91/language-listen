// Some engines (seen on Android system TTS) report voice.lang with an
// underscore ("en_GB") instead of the hyphenated BCP-47 form ("en-GB").
// Intl.DisplayNames and our own code-matching logic both require the
// hyphenated form, so normalize before using a lang code for anything
// beyond passing it straight to the TTS engine itself.
export function normalizeLangCode(lang) {
  return lang.replace(/_/g, '-');
}

function groupVoicesByLang(voices) {
  const groups = new Map();
  for (const voice of voices) {
    if (!voice.lang) continue;
    const code = normalizeLangCode(voice.lang);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(voice);
  }
  return groups;
}

function labelForLang(code) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
  } catch {
    return code;
  }
}

// speechSynthesis.getVoices() is often empty until the browser fires
// voiceschanged (notably Chrome, on first load), so wait for it once
// with a timeout fallback in case a browser never fires the event.
//
// Returns one entry per distinct language, each carrying its own voices —
// most languages will only have one (nothing more to pick), but some
// (seen on desktop with multiple Google TTS voices installed) have several,
// which the settings UI offers as a "Voice" choice only when there's an
// actual choice to make.
export function getAvailableLanguages() {
  if (!('speechSynthesis' in window)) return Promise.resolve([]);

  const synth = window.speechSynthesis;
  const build = () =>
    [...groupVoicesByLang(synth.getVoices())]
      .map(([code, voices]) => ({
        code,
        label: labelForLang(code),
        voices: voices.map((voice) => ({ voiceURI: voice.voiceURI, name: voice.name })),
      }))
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
