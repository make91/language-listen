// Chrome (and other mobile browsers) exempt tabs with genuinely active
// audio/video playback from background throttling/freezing, but not tabs
// merely running a JS timer — which is all the "thinking time" / "pause
// after answer" gaps used to be. Generating real (silent) audio for those
// gaps and playing it through the same persistent <audio> element used for
// real clips means the whole session — not just the clips with actual
// recorded/spoken audio — reads as continuous playback to the browser.
const SAMPLE_RATE = 8000; // silence needs no fidelity; keeps clips small
const cache = new Map();

function writeString(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

// A minimal 16-bit mono PCM WAV header followed by zeroed samples (silence).
// No encoder library needed — silence is just zero bytes, and ArrayBuffers
// are zero-initialized already.
function encodeSilentWav(durationMs) {
  const sampleCount = Math.max(1, Math.round((durationMs / 1000) * SAMPLE_RATE));
  const dataSize = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  return buffer;
}

// Cached by (rounded) duration — a session only ever needs a couple of
// distinct clips (thinking time, pause after answer), reused every card.
export function getSilentAudioUrl(durationMs) {
  const key = Math.round(durationMs);
  if (cache.has(key)) return cache.get(key);
  const url = URL.createObjectURL(new Blob([encodeSilentWav(key)], { type: 'audio/wav' }));
  cache.set(key, url);
  return url;
}
