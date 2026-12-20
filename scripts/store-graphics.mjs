#!/usr/bin/env node
// Google Play graphics: store/screenshots/*.png (1080×1920, upload in file-name
// order) and store/feature-graphic.png (1024×500).
//
//   npm run build && node scripts/store-graphics.mjs
//
// Each scene is the web build in Chromium at 360×640 CSS px ×3, driven through
// the Japanese smart deck (build/smart-japanese.apkg, made by tools/smart-deck)
// with romaji on, then framed with a caption, the same layout as Dustwise's.
// Headless Chromium has no voices, so a fake speechSynthesis lists Japanese and
// English ones and "speaks" each line in 2.5 s. The web build looks the
// same as the Android app's.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DECK = join(ROOT, 'build/smart-japanese.apkg');
const OUT = join(ROOT, 'store');
const PORT = 4183;
const URL = `http://127.0.0.1:${PORT}/`;

const BG = '#0E5A66'; // the app's petrol accent
const BEZEL = '#0F2A30'; // the app's ink
// Inter from Google Fonts: the container's system-ui falls back to DejaVu.
const FONT = `'Inter', system-ui, sans-serif`;
const FONT_LINK = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap">';

// Captions stay literal: Play rejects screenshots promising what the app doesn't do.
const SCENES = [
  { file: '1-player.png', caption: 'Practise a language hands\u2011free, even with the screen off' },
  { file: '2-decks.png', caption: 'Ready\u2011made decks: one new word at a time' },
  { file: '3-browse.png', caption: 'Follow along: romaji under every sentence, translations ahead hidden' },
  { file: '4-settings.png', caption: 'Your own thinking time, pauses, voices and speed' },
  { file: '5-own-deck.png', caption: 'Or open your own .apkg flashcard decks and check how they sound' },
];

// The ready-made decks list comes from the local pack build (scripts/build-packs), not the live server, so the
// shot shows what the next upload will list.
const PACKS = join(ROOT, 'build/packs');
const INDEX_URL = 'https://marcuskivi.com/language-listen/packs/index.json';

function fakeSpeech() {
  const mk = (lang, name) => ({ lang, name, voiceURI: name, localService: true, default: false });
  // Every catalogue language has a voice, as on a phone with Google's voices installed, so no deck shows the
  // missing-voice note.
  const voices = [
    mk('ja-JP', 'Japanese (Japan) 1'), mk('ja-JP', 'Japanese (Japan) 2'), mk('en-US', 'English (US) 1'), mk('en-GB', 'English (UK) 1'),
    mk('fi-FI', 'Finnish (Finland) 1'), mk('el-GR', 'Greek (Greece) 1'), mk('sv-SE', 'Swedish (Sweden) 1'),
  ];
  const synth = {
    speaking: false, pending: false, paused: false,
    getVoices: () => voices,
    addEventListener() {}, removeEventListener() {},
    speak(u) { setTimeout(() => u.onstart?.(), 10); setTimeout(() => u.onend?.(), 2500); },
    cancel() {}, pause() {}, resume() {},
  };
  // A plain assignment is silently ignored: speechSynthesis is a getter on Window.
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => synth });
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
  // Use the <input type=file> path rather than the File System Access picker.
  delete window.showOpenFilePicker;
}

// The sheets slide in over 0.2 s; shots wait for them to settle.
const settle = (p, ms = 500) => p.waitForTimeout(ms);

async function captureScenes(browser) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, locale: 'en-US', colorScheme: 'light' });
  const p = await ctx.newPage();
  await p.addInitScript(fakeSpeech);
  await p.route(INDEX_URL, (route) => route.fulfill({ path: join(PACKS, 'index.json'), contentType: 'application/json' }));
  await p.goto(URL);
  const shots = {};
  await p.locator('[data-role="pack"]').first().waitFor();
  await settle(p, 1000); // the voice check, so the rows settle
  shots['2-decks.png'] = await p.screenshot();

  // Your own deck: Check the sound.
  await p.setInputFiles('[data-role="file-input"]', DECK);
  await p.locator('.sheet [data-role="confirm"]').waitFor();
  await settle(p);
  shots['5-own-deck.png'] = await p.screenshot();

  // Sounds right, start: Listen. Tuning over it.
  await p.click('.sheet [data-role="confirm"]');
  await p.locator('[data-role="pause-resume"]').waitFor();
  await p.click('[data-role="tuning"]');
  await p.locator('.sheet [data-role="start"]').waitFor();
  await settle(p, 1500); // the voice pickers fill in
  shots['4-settings.png'] = await p.screenshot();
  await p.keyboard.press('Escape');
  await settle(p, 300);

  // Card 259, 今日、何食べる？, past the first cards' one-word sentences.
  await p.click('[data-role="transcript"]');
  await p.fill('.sheet [data-role="jump-input"]', '259');
  await p.press('.sheet [data-role="jump-input"]', 'Enter');
  await p.waitForFunction(() => document.querySelector('.sheet [data-row-index="258"] [data-role="num"]')?.textContent === 'Now');
  // The transcript while card 259 is still at its prompt: the cards after it,
  // and its own translation, are blurred until they are spoken.
  await p.evaluate(() => {
    const row = document.querySelector('.sheet [data-row-index="256"]');
    const list = document.querySelector('.sheet [data-role="list"]');
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
  });
  await settle(p, 300);
  shots['3-browse.png'] = await p.screenshot();

  // Back on the card, the moment the English is spoken.
  await p.click('.sheet [data-role="close"]');
  await p.waitForFunction(() => document.querySelector('[data-role="answer-text"]')?.classList.contains('border-ink'), null, { timeout: 15000 });
  await p.evaluate(() => window.scrollTo(0, 0));
  await settle(p, 200);
  shots['1-player.png'] = await p.screenshot();
  await ctx.close();
  return shots;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function frameHtml(caption, png) {
  const screenW = 820;
  const screenH = Math.round((screenW * 640) / 360);
  return `<!doctype html><html><head><meta charset="utf-8">${FONT_LINK}<style>
html,body{margin:0;width:1080px;height:1920px;overflow:hidden}
body{background:${BG};font-family:${FONT};display:flex;flex-direction:column;align-items:center}
h1{color:#fff;font-size:64px;line-height:1.2;font-weight:600;text-align:center;margin:0;padding:0 70px;
  height:${1920 - screenH - 100}px;flex:none;display:flex;align-items:center;justify-content:center;letter-spacing:-0.5px}
.screen{flex:none;width:${screenW}px;height:${screenH}px;border-radius:44px;overflow:hidden;
  box-shadow:0 0 0 14px ${BEZEL}, 0 20px 60px rgba(0,0,0,.35)}
.screen img{display:block;width:100%;height:100%}
</style></head><body><h1>${esc(caption)}</h1>
<div class="screen"><img alt="" src="data:image/png;base64,${png.toString('base64')}"></div></body></html>`;
}

function featureGraphicHtml() {
  const icon = readFileSync(join(ROOT, 'design/icon.svg'), 'utf8')
    // The middle 72 of the 108 canvas, as a launcher shows it.
    .replace('width="512" height="512" viewBox="0 0 108 108"', 'width="230" height="230" viewBox="18 18 72 72"');
  return `<!doctype html><html><head><meta charset="utf-8">${FONT_LINK}<style>
html,body{margin:0;width:1024px;height:500px;overflow:hidden}
body{background:${BG};font-family:${FONT};color:#fff;display:flex;align-items:center;justify-content:center;gap:48px}
.icon{width:230px;height:230px;border-radius:52px;overflow:hidden;flex:none;box-shadow:0 16px 40px rgba(0,0,0,.3)}
.icon svg{display:block}
h1{font-size:72px;font-weight:700;margin:0;letter-spacing:-1px;white-space:nowrap}
p{font-size:36px;margin:12px 0 0;opacity:.92;line-height:1.25;max-width:560px}
</style></head><body><div class="icon">${icon}</div>
<div><h1>Language Listen</h1><p>Hands-free language practice, even with the screen off</p></div></body></html>`;
}

async function render(browser, html, width, height) {
  const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await p.setContent(html);
  await p.evaluate(() => document.fonts.ready);
  const png = await p.screenshot(); // opaque: Play refuses a feature graphic with transparency
  await p.close();
  return png;
}

if (!existsSync(join(ROOT, 'dist/index.html'))) throw new Error('No dist/: run npm run build first.');
if (!existsSync(DECK)) throw new Error(`No ${DECK}: build it with tools/smart-deck/build-tatoeba.`);
if (!existsSync(join(PACKS, 'index.json'))) throw new Error('No build/packs/index.json: run scripts/build-packs first.');

const server = spawn(join(ROOT, 'node_modules/.bin/vite'), ['preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(URL)).ok) break; } catch {}
    if (i > 50) throw new Error('vite preview did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
  const browser = await chromium.launch();
  try {
    const shots = await captureScenes(browser);
    mkdirSync(join(OUT, 'screenshots'), { recursive: true });
    for (const { file, caption } of SCENES) {
      writeFileSync(join(OUT, 'screenshots', file), await render(browser, frameHtml(caption, shots[file]), 1080, 1920));
    }
    writeFileSync(join(OUT, 'feature-graphic.png'), await render(browser, featureGraphicHtml(), 1024, 500));
    console.log(`wrote ${SCENES.length} screenshots and the feature graphic to store/`);
  } finally {
    await browser.close();
  }
} finally {
  server.kill();
}
