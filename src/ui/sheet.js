// A sheet slides over the screen it belongs to and closing it returns you to
// where you were: tap outside, back, or its own close button. One open at a
// time on top of another is fine (Tuning → Voices); each closes on its own.
import { pushBackHandler } from './backButton.js';

const openSheets = new Set();

// render(body, close): fills the sheet's body; may return a cleanup function.
// full: the sheet takes the whole height (Tuning, the transcript, Check the sound).
// label: the sheet's accessible name.
export function openSheet(render, { full = false, label = '', onClose = null } = {}) {
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  const sheet = document.createElement('div');
  sheet.className = `sheet${full ? ' sheet-full' : ''}`;
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  if (label) sheet.setAttribute('aria-label', label);
  sheet.innerHTML = '<div class="grab" aria-hidden="true"></div><div data-role="sheet-body"></div>';
  const lastFocus = document.activeElement;
  document.body.append(scrim, sheet);
  document.body.style.overflow = 'hidden';

  let closed = false;
  let cleanup = null;
  const popBack = pushBackHandler(() => close());
  openSheets.add(close);
  function close() {
    if (closed) return;
    closed = true;
    openSheets.delete(close);
    popBack();
    cleanup?.();
    scrim.remove();
    sheet.remove();
    if (!document.querySelector('.sheet')) document.body.style.overflow = '';
    lastFocus?.focus?.({ preventScroll: true });
    onClose?.();
  }
  scrim.addEventListener('click', close);
  sheet.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  });
  const body = sheet.querySelector('[data-role="sheet-body"]');
  cleanup = render(body, close) ?? null;
  sheet.setAttribute('tabindex', '-1');
  sheet.focus({ preventScroll: true });
  return close;
}

// Closes every open sheet (leaving a screen).
export function closeAllSheets() {
  for (const close of [...openSheets].reverse()) close();
}
