// The ready-made decks' credit (CC BY asks for it, and for the licence's
// address with it): the catalogue's attribution line, its licence name a link.
import { escapeHtml } from './escapeHtml.js';

export const LICENSE_NAME = 'CC BY 2.0 FR';
export const LICENSE_URL = 'https://creativecommons.org/licenses/by/2.0/fr/';
export const TATOEBA_ATTRIBUTION = `Sentences and translations from Tatoeba (tatoeba.org), licensed ${LICENSE_NAME}.`;

// HTML: the line escaped, the licence's name linked to its text.
export function attributionHtml(text = TATOEBA_ATTRIBUTION, url = '') {
  const link = `<a href="${escapeHtml(url || LICENSE_URL)}" target="_blank" rel="noopener" class="underline underline-offset-2">${LICENSE_NAME}</a>`;
  return escapeHtml(text).replace(LICENSE_NAME, link);
}
