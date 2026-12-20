// Settings: what you set once for the whole app (theme, how the sleep timer
// ends), and the credits. Per-deck choices live in Tuning.
import { escapeHtml } from './escapeHtml.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { currentTheme, setTheme } from './theme.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { loadCachedIndex } from '../catalogue/catalogue.js';

const PRIVACY_URL = 'https://marcuskivi.com/language-listen/privacy.html';
const TATOEBA = 'Sentences and translations from Tatoeba (tatoeba.org), licensed CC BY 2.0 FR.';
const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

const THEMES = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

export function openAppSettings() {
  return openSheet(
    (body, close) => {
      function draw() {
        const theme = currentTheme();
        const fade = loadPreferences().sleepFade ?? true;
        const attribution = loadCachedIndex()?.attribution || TATOEBA;
        body.innerHTML = `
          <div class="space-y-6">
            <div class="flex items-center justify-between gap-3">
              <h2 class="font-display text-2xl">Settings</h2>
              <button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
            </div>

            <section class="space-y-2">
              <h3 class="label">Appearance</h3>
              <div class="flex flex-wrap gap-2" role="group" aria-label="Theme">
                ${THEMES.map(([value, label]) => `<button class="chip" data-role="theme" data-value="${value}" aria-pressed="${theme === value}">${label}</button>`).join('')}
              </div>
            </section>

            <section class="space-y-2">
              <h3 class="label">Sleep timer</h3>
              <label class="flex items-center justify-between gap-4">
                <span>
                  <span class="block font-semibold">Fade out the last card</span>
                  <span class="block text-sm muted">When the timer runs out, the voice gets quieter through the card that is playing, then stops.</span>
                </span>
                <input type="checkbox" role="switch" class="switch" data-role="sleep-fade" ${fade ? 'checked' : ''} />
              </label>
            </section>

            <section class="space-y-2">
              <h3 class="label">Credits</h3>
              <p class="text-sm">${escapeHtml(attribution)}</p>
              <p class="text-sm muted">Fonts: Fraunces and Instrument Sans, both under the SIL Open Font License. Sheets: Ionic, under the MIT License.</p>
              <p class="text-sm muted">Opens decks exported from Anki. Language Listen is not affiliated with Anki or AnkiWeb.</p>
            </section>

            <section class="space-y-2">
              <a class="row" href="${PRIVACY_URL}" target="_blank" rel="noopener">
                ${icon('file', 'w-6 h-6 shrink-0')}
                <span class="flex-1 font-semibold">Privacy policy</span>
                ${icon('chevron', 'w-6 h-6 shrink-0')}
              </a>
              <p class="text-xs muted">Language Listen${VERSION ? ` ${escapeHtml(VERSION)}` : ''} · Free, with no ads.</p>
            </section>
          </div>`;
        body.querySelector('[data-role="close"]').addEventListener('click', close);
        body.querySelectorAll('[data-role="theme"]').forEach((chip) =>
          chip.addEventListener('click', () => {
            setTheme(chip.dataset.value);
            draw();
          })
        );
        body.querySelector('[data-role="sleep-fade"]').addEventListener('change', (e) => savePreferences({ sleepFade: e.target.checked }));
      }
      draw();
    },
    { label: 'Settings' }
  );
}
