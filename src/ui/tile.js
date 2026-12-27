// A language tile: the language in its own script, so it reads without colour
// ("日" for Japanese, "Ελ" for Greek, "Sv" for Swedish). The same text is drawn
// as the lock screen's artwork (SessionService.tileBitmap).
import { baseLanguage } from '../catalogue/catalogue.js';
import { escapeHtml } from './escapeHtml.js';
import { SEP } from './sep.js';

const GLYPHS = {
  ja: '日',
  zh: '中',
  ko: '한',
  el: 'Ελ',
  ru: 'Ру',
  uk: 'Ук',
  bg: 'Бг',
  sr: 'Ср',
  ar: 'عر',
  fa: 'فا',
  he: 'עב',
  hi: 'हि',
  th: 'ไท',
  ka: 'ქა',
  hy: 'Հա',
};

export function tileText(lang, fallbackName = '') {
  const base = baseLanguage(lang);
  if (GLYPHS[base]) return GLYPHS[base];
  if (base && base.length >= 2) return base[0].toUpperCase() + base[1];
  const letters = fallbackName.replace(/[^\p{L}]/gu, '');
  return letters ? letters[0].toUpperCase() + (letters[1] ?? '').toLowerCase() : 'LL';
}

export function tileHtml(text, on = false, cls = '') {
  return `<span class="tile ${on ? 'tile-on' : ''} ${cls}" aria-hidden="true">${escapeHtml(text)}</span>`;
}

// A language's own name and its English one: "Svenska · Swedish", "日本語 · Japanese".
export function languageLabel(code) {
  const base = baseLanguage(code);
  if (!base) return '';
  try {
    const english = new Intl.DisplayNames(['en'], { type: 'language' }).of(base);
    const own = new Intl.DisplayNames([base], { type: 'language' }).of(base);
    if (!own || own.toLowerCase() === english.toLowerCase()) return english;
    return `${own.charAt(0).toLocaleUpperCase(base) + own.slice(1)}${SEP}${english}`;
  } catch {
    return code;
  }
}
