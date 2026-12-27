// Settings: what you set once for the whole app (theme, how the sleep timer
// ends), and the credits. Per-deck choices live in Tuning.
import { escapeHtml } from './escapeHtml.js';
import { SEP } from './sep.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { currentTheme, setTheme } from './theme.js';
import { loadCachedIndex, catalogueShown, setCatalogueShown } from '../catalogue/catalogue.js';
import { attributionHtml, TATOEBA_ATTRIBUTION } from './attribution.js';
import { offerPlayApp, PLAY_URL } from './playStore.js';

const PRIVACY_URL = 'https://marcuskivi.com/language-listen/privacy.html';
const SOURCE_URL = 'https://github.com/make91/language-listen';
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
        const index = loadCachedIndex();
        const attribution = index?.attribution || TATOEBA_ATTRIBUTION;
        body.innerHTML = `
          <div class="space-y-6">
            <div class="flex items-center justify-between gap-3">
              <h2 class="font-display text-2xl">Settings</h2>
              <button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
            </div>

            <section class="space-y-2">
              <h3 class="label text-ink">Appearance</h3>
              <div class="flex flex-wrap gap-2" role="group" aria-label="Theme">
                ${THEMES.map(([value, label]) => `<button class="chip" data-role="theme" data-value="${value}" aria-pressed="${theme === value}">${label}</button>`).join('')}
              </div>
            </section>

            <section class="space-y-2">
              <h3 class="label text-ink">Decks</h3>
              <label class="flex items-center gap-3 min-h-12">
                <span class="flex-1 min-w-0">
                  <span class="block font-semibold">Show ready-made languages</span>
                  <span class="block text-sm">Decks of everyday sentences from Tatoeba.</span>
                </span>
                <input data-role="catalogue-shown" type="checkbox" class="switch" ${catalogueShown() ? 'checked' : ''} />
              </label>
            </section>

            <section class="space-y-2">
              <h3 class="label text-ink">Credits</h3>
              <p class="text-sm">${attributionHtml(attribution, index?.license)}</p>
              <p class="text-sm">Fonts: Fraunces and Instrument Sans, both under the SIL Open Font License. Sheets: Ionic, under the MIT License.</p>
            </section>

            <section class="space-y-2">
              <h3 class="label text-ink">About</h3>
              <p class="text-sm">Opens Anki deck files (.apkg). Language Listen is not affiliated with Anki or AnkiWeb.</p>
              ${
                offerPlayApp()
                  ? `<a class="row" href="${PLAY_URL}" target="_blank" rel="noopener">
                      ${icon('download', 'w-6 h-6 shrink-0')}
                      <span class="flex-1 min-w-0">
                        <span class="block font-semibold">Get the Android app</span>
                        <span class="block text-sm">On Google Play. Keeps playing with the screen off</span>
                      </span>
                      ${icon('chevron', 'w-6 h-6 shrink-0')}
                    </a>`
                  : ''
              }
              <a class="row" href="${PRIVACY_URL}" target="_blank" rel="noopener">
                ${icon('file', 'w-6 h-6 shrink-0')}
                <span class="flex-1 font-semibold">Privacy policy</span>
                ${icon('chevron', 'w-6 h-6 shrink-0')}
              </a>
              <a class="row" href="${SOURCE_URL}" target="_blank" rel="noopener">
                ${icon('code', 'w-6 h-6 shrink-0')}
                <span class="flex-1 min-w-0">
                  <span class="block font-semibold">Source code</span>
                  <span class="block text-sm">On GitHub, under the MIT License</span>
                </span>
                ${icon('chevron', 'w-6 h-6 shrink-0')}
              </a>
              <p class="text-xs muted">Language Listen${VERSION ? ` ${escapeHtml(VERSION)}` : ''}${SEP}Free, with no ads.</p>
            </section>
          </div>`;
        body.querySelector('[data-role="close"]').addEventListener('click', close);
        body.querySelector('[data-role="catalogue-shown"]').addEventListener('change', (event) => setCatalogueShown(event.currentTarget.checked));
        body.querySelectorAll('[data-role="theme"]').forEach((chip) =>
          chip.addEventListener('click', () => {
            setTheme(chip.dataset.value);
            draw();
          })
        );
      }
      draw();
    },
    { label: 'Settings' }
  );
}
