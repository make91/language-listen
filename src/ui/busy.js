// A card in the middle of the screen while a deck opens, so a slow one (a
// 252 MB deck takes seconds to copy and read) shows that something is
// happening; it also holds taps off the page meanwhile. A problem shows in the
// same card with an OK button, since the page's own status line can sit below
// the fold. One at a time, on document.body, so the decks screen redrawing
// underneath doesn't take it away.
import { escapeHtml } from './escapeHtml.js';

let el = null;

function ensure() {
  if (el) return el;
  el = document.createElement('div');
  el.className = 'busy-layer';
  el.dataset.role = 'busy';
  document.body.append(el);
  return el;
}

// text: what is happening now ("Reading the deck…").
export function showWorking(text) {
  const layer = ensure();
  layer.classList.remove('busy-clear');
  layer.innerHTML = `
    <div class="busy-card" role="status" aria-live="polite">
      <span class="busy-spinner" aria-hidden="true"></span>
      <span class="font-semibold">${escapeHtml(text)}</span>
    </div>`;
}

export function showProblem(text) {
  const layer = ensure();
  layer.classList.remove('busy-clear');
  layer.innerHTML = `
    <div class="busy-card busy-card-col" role="alert">
      <p class="font-semibold">${escapeHtml(text)}</p>
      <button class="btn w-full" data-role="busy-ok">OK</button>
    </div>`;
  const ok = layer.querySelector('[data-role="busy-ok"]');
  ok.addEventListener('click', hideBusy);
  ok.focus({ preventScroll: true });
}

// Nothing to read any more, but taps still held off the page: the layer goes
// clear while what comes next (a sheet sliding in) takes over the screen.
export function holdTaps() {
  const layer = ensure();
  layer.innerHTML = '';
  layer.classList.add('busy-clear');
}

export function hideBusy() {
  el?.remove();
  el = null;
}
