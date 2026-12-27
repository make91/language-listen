// A sheet slides over the screen it belongs to and closing it returns you to
// where you were: drag it down, tap outside, back, or its own close button.
// One open on top of another is fine (Tuning → Card layout); each closes
// on its own.
//
// It is Ionic's ion-modal as a sheet, for its drag and its animation. Only that one component is loaded, never Ionic's global CSS
// (its body rules would stop the page scrolling); it is styled from style.css
// through its CSS variables and parts. Every sheet is a fresh ion-modal,
// removed once dismissed: Ionic 9 can re-enable the drag gesture of a sheet it
// has dismissed (gesture.enable(true) in a raf after its height animation,
// after destroy() cleared the callbacks), and a reused element then throws
// "t is not a function" at every touch.
import { initialize, createAnimation } from '@ionic/core/components';
import { defineCustomElement } from '@ionic/core/components/ion-modal.js';
import { pushBackHandler } from './backButton.js';
import { sideSheets } from './layout.js';

// A side sheet (wide screens, layout.js) slides in from the right; Ionic's own
// animation for a plain modal rises from below. Instant under reduce-motion.
function slideFromRight(baseEl) {
  const root = baseEl.shadowRoot;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const backdrop = createAnimation()
    .addElement(root.querySelector('ion-backdrop'))
    .fromTo('opacity', '0.01', 'var(--backdrop-opacity)')
    .beforeStyles({ 'pointer-events': 'none' })
    .afterClearStyles(['pointer-events']);
  // Opacity too: Ionic's stylesheet starts a plain modal's wrapper at nearly 0, for its own fade.
  const wrapper = createAnimation()
    .addElement(root.querySelector('.modal-wrapper'))
    .keyframes([
      { offset: 0, opacity: 1, transform: 'translateX(100%)' },
      { offset: 1, opacity: 1, transform: 'translateX(0)' },
    ]);
  return createAnimation()
    .addElement(baseEl)
    .easing('cubic-bezier(0.32, 0.72, 0, 1)')
    .duration(still ? 0 : 280)
    .addAnimation([backdrop, wrapper]);
}
const slideToRight = (baseEl) => slideFromRight(baseEl).direction('reverse');

let defined = false;
function define() {
  if (defined) return;
  // Back is ours (backButton.js), so Ionic's own hardware back handling stays off.
  initialize({ mode: 'md', hardwareBackButton: false });
  defineCustomElement();
  defined = true;
}

const openSheets = new Set();
// Sheets still on screen, closing ones included: the page behind stays still
// until the last one has gone (html.sheet-open in style.css).
const shown = new Set();
// Sheets still sliding in: see sheetsPresented().
const presenting = new Set();
// Also makes everything but the top sheet inert: the page behind (and a sheet under another) can't be reached by
// TalkBack's swipes, a keyboard's Tab or a tap, as in a native dialog. Without it, swiping back past a sheet's first
// item landed on the Listen screen underneath.
function lockPage() {
  document.documentElement.classList.toggle('sheet-open', shown.size > 0);
  const top = [...shown].at(-1);
  const app = document.getElementById('app');
  if (app) app.inert = shown.size > 0;
  for (const modal of shown) modal.inert = modal !== top;
}

// render(body, close): fills the sheet's body; may return a cleanup function.
// The body is the sheet's scrolling part; a body with a list scrolling inside
// it marks that list with the class ion-content-scroll-host, so dragging the
// list scrolls it and the sheet only moves once it is at its top.
// full: the sheet takes the whole height (Tuning, the transcript, Card layout).
// label: the sheet's accessible name.
export function openSheet(render, { full = false, label = '', onClose = null } = {}) {
  define();
  const modal = document.createElement('ion-modal');
  const htmlAttributes = label ? { 'aria-label': label } : undefined;
  if (sideSheets()) {
    modal.className = 'side-modal';
    Object.assign(modal, { showBackdrop: true, backdropDismiss: true, enterAnimation: slideFromRight, leaveAnimation: slideToRight, htmlAttributes });
  } else {
    modal.className = `sheet-modal${full ? ' sheet-modal-full' : ''}`;
    Object.assign(modal, {
      // Open (1) or gone (0): the drag has no stop halfway.
      breakpoints: [0, 1],
      initialBreakpoint: 1,
      handle: true,
      showBackdrop: true,
      backdropBreakpoint: 0,
      backdropDismiss: true,
      expandToScroll: false,
      htmlAttributes,
    });
  }
  const body = document.createElement('div');
  body.className = `sheet ion-content-scroll-host${full ? ' sheet-full' : ''}`;
  body.dataset.role = 'sheet-body';
  modal.append(body);
  document.body.append(modal);
  shown.add(modal);
  lockPage();
  const lastFocus = document.activeElement;

  let closed = false;
  let cleanup = null;
  const popBack = pushBackHandler(() => close());
  openSheets.add(close);
  const presented = modal.present();
  presenting.add(presented);
  presented.finally(() => presenting.delete(presented));

  function close() {
    if (closed) return;
    closed = true;
    openSheets.delete(close);
    popBack();
    presented.then(() => modal.dismiss());
  }
  // However it went (drag, backdrop, Escape, close()), it ends here.
  modal.addEventListener('ionModalDidDismiss', () => {
    closed = true;
    openSheets.delete(close);
    popBack();
    cleanup?.();
    // After Ionic has finished with it: removed in the event itself, it is put back.
    setTimeout(() => modal.remove(), 0);
    shown.delete(modal);
    lockPage();
    lastFocus?.focus?.({ preventScroll: true });
    onClose?.();
  });
  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  });
  cleanup = render(body, close) ?? null;
  return close;
}

// Resolves once every sheet opened so far has finished sliding in (at once if
// none is): until then its backdrop isn't there to take taps, and a tap meant
// for something else lands on the page behind (busy.js holds them off until this).
export function sheetsPresented() {
  return Promise.allSettled([...presenting]);
}

// Closes every open sheet (leaving a screen).
export function closeAllSheets() {
  for (const close of [...openSheets].reverse()) close();
}
