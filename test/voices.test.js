// Covers the voice list arriving in pieces. speechSynthesis.getVoices() starts
// empty in Chrome and voiceschanged fires repeatedly as voice sets load, so a
// single read — or a single await — sees a partial list as often as a whole
// one. That made the language picker show everything, some languages or
// nothing depending on timing, and a reload "fix" it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installEngine, freshImport, voice, settle } from './fakeEngine.mjs';

const MODULE = new URL('../src/audio/voices.js', import.meta.url).href;

// getAvailableLanguages() resolves with whatever is ready and
// onLanguagesChanged() delivers the rest, so the pair is the real contract.
async function finalLanguages(engine, batches) {
  const { getAvailableLanguages, onLanguagesChanged, setVoiceTimeouts } = await freshImport(MODULE);
  setVoiceTimeouts({ maxWait: 60, watch: 400 });
  let newest = null;
  const stop = onLanguagesChanged((languages) => { newest = languages; });
  const first = await getAvailableLanguages();
  for (const batch of batches) {
    await settle(15);
    engine.addVoices(...batch);
  }
  await settle(20);
  stop();
  return (newest ?? first).map((l) => l.code).sort();
}

test('voices already loaded: every language straight away', async () => {
  const engine = installEngine({ initial: [voice('en-US', 'a'), voice('sv-SE', 'b')] });
  const { getAvailableLanguages } = await freshImport(MODULE);
  const languages = await getAvailableLanguages();
  assert.deepEqual(languages.map((l) => l.code).sort(), ['en-US', 'sv-SE']);
});

test('a partial first firing is followed by the rest', async () => {
  const engine = installEngine({ initial: [] });
  const codes = await finalLanguages(engine, [
    [voice('en-US', 'a')],
    [voice('sv-SE', 'b'), voice('ja-JP', 'c')],
  ]);
  assert.deepEqual(codes, ['en-US', 'ja-JP', 'sv-SE']);
});

test('voices dribbling in one at a time all arrive', async () => {
  const engine = installEngine({ initial: [] });
  const codes = await finalLanguages(engine, [
    [voice('en-US', 'a')], [voice('sv-SE', 'b')], [voice('ja-JP', 'c')],
    [voice('de-DE', 'd')], [voice('fr-FR', 'e')],
  ]);
  assert.deepEqual(codes, ['de-DE', 'en-US', 'fr-FR', 'ja-JP', 'sv-SE']);
});

test('more voices after a non-empty first read still come through', async () => {
  const engine = installEngine({ initial: [voice('en-US', 'a')] });
  const codes = await finalLanguages(engine, [[voice('sv-SE', 'b')]]);
  assert.deepEqual(codes, ['en-US', 'sv-SE']);
});

test('an engine that never fires the event resolves empty rather than hanging', async () => {
  installEngine({ initial: [] });
  const { getAvailableLanguages, setVoiceTimeouts } = await freshImport(MODULE);
  setVoiceTimeouts({ maxWait: 60, watch: 400 });
  const languages = await getAvailableLanguages();
  assert.deepEqual(languages, []);
});

// The tests above shorten the waits to stay quick, so check the shipped
// defaults separately — a five-second cap that silently became fifty
// milliseconds would reintroduce the empty-list bug on a cold start.
test('the default waits are the generous shipped ones', async () => {
  installEngine({ initial: [] });
  const { getAvailableLanguages } = await freshImport(MODULE);
  const started = Date.now();
  await getAvailableLanguages();
  const waited = Date.now() - started;
  assert.ok(waited > 4000, `waited only ${waited}ms before giving up on the voice list`);
});

test('repeated firings that add nothing do not notify', async () => {
  const engine = installEngine({ initial: [voice('en-US', 'a')] });
  const { onLanguagesChanged, setVoiceTimeouts } = await freshImport(MODULE);
  setVoiceTimeouts({ maxWait: 60, watch: 400 });
  let calls = 0;
  const stop = onLanguagesChanged(() => { calls += 1; });
  for (let i = 0; i < 5; i += 1) engine.poke();
  await settle(20);
  stop();
  assert.equal(calls, 0, 'only a genuinely longer list is worth re-rendering for');
});

test('unsubscribing stops the callbacks', async () => {
  const engine = installEngine({ initial: [] });
  const { onLanguagesChanged, setVoiceTimeouts } = await freshImport(MODULE);
  setVoiceTimeouts({ maxWait: 60, watch: 400 });
  let calls = 0;
  const stop = onLanguagesChanged(() => { calls += 1; });
  stop();
  engine.addVoices(voice('sv-SE', 'b'));
  await settle(20);
  assert.equal(calls, 0);
});

test('an underscored lang code is normalized to the hyphenated form', async () => {
  installEngine({ initial: [voice('en_GB', 'a')] });
  const { getAvailableLanguages } = await freshImport(MODULE);
  const languages = await getAvailableLanguages();
  assert.deepEqual(languages.map((l) => l.code), ['en-GB']);
});
