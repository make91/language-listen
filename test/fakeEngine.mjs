// A fake speechSynthesis plus the globals the settings view touches, so the
// voice-loading logic can be driven at will: these bugs were all about timing
// and precedence, which no amount of clicking around reliably reproduces.
import { JSDOM } from 'jsdom';

export const voice = (lang, name) => ({ lang, name, voiceURI: name });

// `initial` are the voices present when the page loads; addVoices() appends
// more and fires voiceschanged, the way an engine reveals them in batches.
export function installEngine({ initial = [], prefs = null } = {}) {
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/' });
  let voices = [...initial];
  const handlers = [];

  dom.window.speechSynthesis = {
    getVoices: () => voices,
    addEventListener: (type, fn) => { if (type === 'voiceschanged') handlers.push(fn); },
    removeEventListener: (type, fn) => {
      if (type !== 'voiceschanged') return;
      const i = handlers.indexOf(fn);
      if (i >= 0) handlers.splice(i, 1);
    },
  };

  const store = prefs ? { 'language-listen:preferences': JSON.stringify(prefs) } : {};
  Object.defineProperty(dom.window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
  });

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  // The page dispatches events it makes itself (new Event(...)); jsdom accepts only its own.
  globalThis.Event = dom.window.Event;
  // Node 21+ has a global navigator with only a getter, so plain assignment throws there.
  Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: dom.window.navigator });

  return {
    dom,
    // The saved preferences as they stand, for asserting what Start wrote.
    saved: () => (store['language-listen:preferences'] ? JSON.parse(store['language-listen:preferences']) : {}),
    addVoices(...added) {
      voices = [...voices, ...added];
      handlers.slice().forEach((fn) => fn());
    },
    // Fires the event without adding anything, which engines do too.
    poke() {
      handlers.slice().forEach((fn) => fn());
    },
  };
}

// Modules read `isNative` and the voice list at import time in places, so each
// test gets its own copy rather than a shared one from the module cache.
export async function freshImport(path) {
  return import(`${path}?t=${Date.now()}-${Math.random()}`);
}

export const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
