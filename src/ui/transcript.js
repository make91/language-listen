// The transcript: every card of the session, in its order, in a sheet over
// Listen (it was Browse). The current line is framed and marked Now, and it
// follows playback like lyrics until you scroll away. Translations ahead stay
// hidden until spoken, as they are on the card. Tap a line to play from it.
import { escapeHtml } from './escapeHtml.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { readingLine, readingHidesWithTranslation, isRevealed } from './reading.js';

// Only a window of rows is in the page: WINDOW_BEFORE and WINDOW_AFTER around
// the current card when it opens, CHUNK more added as you scroll near either
// end, and the far end dropped past MAX_ROWS. Every row of a 10,000-card deck
// in the page made each frame of dragging the sheet cost the whole list: at
// phone speed a drag down took over 7 s to play out and the app looked frozen.
const WINDOW_BEFORE = 40;
const WINDOW_AFTER = 120;
const CHUNK = 80;
const MAX_ROWS = 320;
// How close to an end (in px) the scroll gets before more rows are added there.
const EDGE_PX = 800;

const PHASE_WORDS = { prompt: 'Sentence', think: 'Think', answer: 'Answer', rest: 'Pause' };

// A side's language as a lang attribute (empty when the session has none), for TalkBack's voice.
function langAttr(lang) {
  return lang ? ` lang="${escapeHtml(lang)}"` : '';
}

// The row's button, as TalkBack reads it. The button covers the whole row but holds no text: TalkBack reads a
// button as one flattened label in the default voice, so the sentence and translation sit beside it as plain text,
// each read in its own language (their lang attributes). Three stops per row: button, sentence, translation.
function rowLabel(index, isCurrent) {
  return `Card ${index + 1}, ${isCurrent ? 'now playing' : 'play from here'}`;
}

// The current row's outline is drawn inside its edge: outside it, the scrolling list clipped its top at scrollTop 0.
function rowClass(isCurrent) {
  return `browse-row relative flex gap-3 px-2 py-2.5 ${isCurrent ? 'rounded-lg outline-2 -outline-offset-2 outline-ink bg-sea' : 'border-b border-line'}`;
}

function renderRow(session, card, index, currentIndex, hideUpcoming, phase) {
  const { promptText, answerText, promptLang, answerLang } = session.textForCard(card);
  const isCurrent = index === currentIndex;
  // The current row's answer isn't revealed until playback reaches it, as on the card.
  const blurBack = hideUpcoming && (index > currentIndex || (isCurrent && !isRevealed(phase)));
  const { settings } = session;
  const showReading = card.reading && settings.readingDisplay !== 'off';
  const blurReading = blurBack && readingHidesWithTranslation(settings);
  const reading = (line) =>
    showReading && readingLine(settings) === line
      ? `<p class="card-text text-sm text-pet break-words whitespace-pre-line ${blurReading ? 'blur-sm select-none' : ''}" ${blurReading ? 'aria-hidden="true"' : ''} ${readingHidesWithTranslation(settings) ? 'data-blur-with-back' : ''}>${escapeHtml(card.reading)}</p>`
      : '';

  return `
    <div data-row-index="${index}" class="${rowClass(isCurrent)} w-full text-left">
      <button data-role="row-play" class="absolute inset-0 rounded-lg" aria-label="${rowLabel(index, isCurrent)}"></button>
      <span data-role="num" aria-hidden="true" class="w-12 shrink-0 pt-0.5 text-xs ${isCurrent ? 'font-bold' : 'muted'}">${isCurrent ? 'Now' : index + 1}</span>
      <div class="min-w-0 flex-1 pointer-events-none">
        <p class="card-text break-words ${isCurrent ? 'font-semibold' : ''}"${promptText ? langAttr(promptLang) : ''}>${escapeHtml(promptText) || '(no text)'}</p>
        ${reading('prompt')}
        <p data-blur-with-back class="card-text text-sm muted break-words ${blurBack ? 'blur-sm select-none' : ''}" ${blurBack ? 'aria-hidden="true"' : ''}${langAttr(answerLang)}>${escapeHtml(answerText)}</p>
        ${reading('answer')}
      </div>
    </div>
  `;
}

export function openTranscript(session) {
  return openSheet((body, close) => renderTranscript(body, { session, close }), { full: true, label: 'Transcript' });
}

// The transcript as a column beside Listen (layout.js): no close button, and
// none of its own playback controls, since Listen's are right beside it.
// onHide(): hides the column (a button where the sheet has Close). Returns its cleanup.
export function renderTranscriptPanel(container, session, { onHide }) {
  return renderTranscript(container, { session, close: () => {}, panel: true, onHide });
}

function renderTranscript(container, { session, close, panel = false, onHide = null }) {
  const prefs = loadPreferences();
  let hideUpcoming = prefs.hideUpcomingTranslations ?? true;
  const total = session.queue.length;
  let highlightedIndex = session.currentCardIndex;
  let currentPhase = session.currentProgress().phase;

  container.innerHTML = `
    <div class="flex flex-col flex-1 min-h-0">
      <div class="flex items-center justify-between gap-3">
        <h2 class="font-display text-2xl">Transcript</h2>
        ${
          panel
            ? `<button data-role="hide-transcript" class="icon-btn" aria-label="Hide transcript" aria-expanded="true">${icon('chevron', 'w-6 h-6')}</button>`
            : `<button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>`
        }
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <form data-role="jump-form" class="flex gap-2">
          <input data-role="jump-input" type="number" inputmode="numeric" min="1" max="${total}" placeholder="Go to card #" aria-label="Go to card number, 1 to ${total}" class="field w-36" />
          <button class="btn btn-q btn-sm min-w-12">Go</button>
        </form>
        <button data-role="hide-toggle" class="chip" aria-pressed="${hideUpcoming}">${icon('eye', 'w-4 h-4')}Translations ahead: ${hideUpcoming ? 'hidden' : 'shown'}</button>
      </div>
      <div data-role="list" class="ion-content-scroll-host mt-3 flex-1 min-h-0 overflow-y-auto overscroll-contain -mx-1 px-1"></div>
      <button data-role="jump-to-current" class="hidden relative z-10 self-center -mt-14 mb-2 btn btn-sm shadow-lg">↓ Back to now</button>
      <div class="${panel ? 'hidden' : 'flex'} items-center gap-3 border-t border-line pt-3">
        <p data-role="where" class="flex-1 min-w-0 text-sm font-semibold leading-snug whitespace-pre-line"></p>
        <button data-role="replay" class="icon-btn" aria-label="Replay">${icon('replay', 'w-6 h-6')}</button>
        <button data-role="pause-resume" class="grid place-items-center w-16 h-12 rounded-xl bg-sig text-onsig"></button>
        <button data-role="next" class="icon-btn" aria-label="Next card">${icon('next', 'w-6 h-6')}</button>
      </div>
    </div>
  `;

  const $ = (role) => container.querySelector(`[data-role="${role}"]`);
  const list = $('list');
  const jumpToCurrentBtn = $('jump-to-current');

  // The rows in the page are start..end-1. Rows are rendered from the live
  // state when added, so a card that advanced meanwhile still shows correctly.
  let start = 0;
  let end = 0;
  const rows = (from, to) => {
    let html = '';
    for (let i = from; i < to; i++) html += renderRow(session, session.queue[i], i, highlightedIndex, hideUpcoming, currentPhase);
    return html;
  };
  // Rows added or removed above the visible ones would push them; scrolling
  // by the same amount keeps the view still (a no-op where the browser's own
  // scroll anchoring has already done it).
  function keepingView(change) {
    const anchor = [...list.children].find((row) => row.getBoundingClientRect().bottom > list.getBoundingClientRect().top) ?? list.lastElementChild;
    const before = anchor?.getBoundingClientRect().top;
    change();
    if (anchor?.isConnected) {
      const shift = anchor.getBoundingClientRect().top - before;
      if (shift) list.scrollTop += shift;
    }
  }

  // The window around the current card, from scratch.
  function renderList() {
    start = Math.max(0, highlightedIndex - WINDOW_BEFORE);
    end = Math.min(total, highlightedIndex + WINDOW_AFTER);
    list.innerHTML = rows(start, end);
  }

  function addBelow() {
    const to = Math.min(total, end + CHUNK);
    list.insertAdjacentHTML('beforeend', rows(end, to));
    end = to;
    if (end - start > MAX_ROWS) {
      const drop = end - start - MAX_ROWS;
      keepingView(() => {
        for (let i = 0; i < drop; i++) list.firstElementChild.remove();
      });
      start += drop;
    }
  }

  function addAbove() {
    const from = Math.max(0, start - CHUNK);
    keepingView(() => list.insertAdjacentHTML('afterbegin', rows(from, start)));
    start = from;
    if (end - start > MAX_ROWS) {
      const drop = end - start - MAX_ROWS;
      for (let i = 0; i < drop; i++) list.lastElementChild.remove();
      end -= drop;
    }
  }

  function growTowardsScroll() {
    if (list.scrollHeight - list.scrollTop - list.clientHeight < EDGE_PX && end < total) addBelow();
    else if (list.scrollTop < EDGE_PX && start > 0) addAbove();
  }
  list.addEventListener('scroll', growTowardsScroll, { passive: true });

  function renderControls({ status, phase }) {
    const paused = status === 'paused';
    $('pause-resume').innerHTML = icon(paused ? 'play' : 'pause', 'w-7 h-7');
    $('pause-resume').setAttribute('aria-label', paused ? 'Resume' : 'Pause');
    // Two lines, not one with a separator: next to the three buttons a 360 dp screen has no room for both on one line.
    $('where').textContent = `${paused ? 'Paused' : PHASE_WORDS[phase] ?? ''}\nCard ${session.currentCardIndex + 1}`;
    $('next').disabled = session.currentCardIndex >= total - 1;
  }
  renderControls(session.currentProgress());

  // Only follow the current card while the user hasn't scrolled elsewhere —
  // otherwise every card advance would yank their view back. Only the user's
  // own input counts as scrolling away: the list also scrolls by itself
  // (following, keeping still while rows are added above, rows taking their
  // real height), and every one of those fires the same 'scroll' event.
  let autoFollow = true;
  renderList();

  function scrollToCurrentRow() {
    if (highlightedIndex < start || highlightedIndex >= end) renderList();
    // Only the list scrolls: scrollIntoView would also scroll the sheet's own
    // wrapper (Ionic's), sliding the whole transcript up out of its sheet.
    // Rows take their final height a moment after they are added (fonts, the
    // wrapped lines), so it centres again once they have.
    const centre = () => {
      const row = list.querySelector(`[data-row-index="${highlightedIndex}"]`);
      if (!row) return;
      const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTop += offset - (list.clientHeight - row.offsetHeight) / 2;
    };
    centre();
    // A user who has scrolled away meanwhile keeps their place.
    const again = () => autoFollow && centre();
    requestAnimationFrame(() => requestAnimationFrame(again));
    setTimeout(again, 150);
  }
  scrollToCurrentRow();

  function handleUserScroll() {
    if (!autoFollow) return;
    autoFollow = false;
    jumpToCurrentBtn.classList.remove('hidden');
  }
  for (const type of ['wheel', 'touchmove']) list.addEventListener(type, handleUserScroll, { passive: true });

  jumpToCurrentBtn.addEventListener('click', () => {
    autoFollow = true;
    jumpToCurrentBtn.classList.add('hidden');
    scrollToCurrentRow();
  });

  function jumpTo(cardIndex) {
    if (Number.isNaN(cardIndex) || cardIndex < 0 || cardIndex >= total) return;
    session.jumpToCard(cardIndex);
    autoFollow = true;
    jumpToCurrentBtn.classList.add('hidden');
  }

  $('jump-form').addEventListener('submit', (event) => {
    event.preventDefault();
    jumpTo(Number($('jump-input').value) - 1);
    $('jump-input').value = '';
    $('jump-input').blur();
  });
  list.addEventListener('click', (event) => {
    const row = event.target.closest('[data-row-index]');
    if (row) jumpTo(Number(row.dataset.rowIndex));
  });

  $('hide-toggle').addEventListener('click', () => {
    hideUpcoming = !hideUpcoming;
    savePreferences({ hideUpcomingTranslations: hideUpcoming });
    $('hide-toggle').setAttribute('aria-pressed', String(hideUpcoming));
    $('hide-toggle').innerHTML = `${icon('eye', 'w-4 h-4')}Translations ahead: ${hideUpcoming ? 'hidden' : 'shown'}`;
    renderList();
    scrollToCurrentRow();
  });

  $('pause-resume').addEventListener('click', () => (session.status === 'paused' ? session.resume() : session.pause()));
  $('replay').addEventListener('click', () => session.replay());
  $('next').addEventListener('click', () => session.jumpToCard(session.currentCardIndex + 1));
  $('close')?.addEventListener('click', close);
  $('hide-transcript')?.addEventListener('click', () => onHide?.());

  // Reveal (or re-hide) the current row's translation to match the phase.
  function updateCurrentRowBlur(rowIndex, phase) {
    if (!hideUpcoming) return;
    for (const el of list.querySelectorAll(`[data-row-index="${rowIndex}"] [data-blur-with-back]`)) {
      el.classList.toggle('blur-sm', !isRevealed(phase));
      el.classList.toggle('select-none', !isRevealed(phase));
      // A blurred translation is hidden from TalkBack too, or it would read out what the screen keeps hidden.
      el.toggleAttribute('aria-hidden', !isRevealed(phase));
    }
  }

  function markRow(index, current) {
    const row = list.querySelector(`[data-row-index="${index}"]`);
    if (!row) return;
    row.className = `${rowClass(current)} w-full text-left`;
    const num = row.querySelector('[data-role="num"]');
    num.textContent = current ? 'Now' : String(index + 1);
    row.querySelector('[data-role="row-play"]').setAttribute('aria-label', rowLabel(index, current));
    num.className = `w-12 shrink-0 pt-0.5 text-xs ${current ? 'font-bold' : 'muted'}`;
    row.querySelector('.card-text')?.classList.toggle('font-semibold', current);
  }

  function onProgress(event) {
    const { status, phase, card } = event.detail;
    renderControls(event.detail);
    if (status === 'stopped' || status === 'finished') {
      close();
      return;
    }
    const newCardIndex = session.currentCardIndex;
    currentPhase = phase;
    // Runs even when the card hasn't changed: the move to the answer is when its translation shows.
    if (card) updateCurrentRowBlur(newCardIndex, phase);
    if (newCardIndex === highlightedIndex || !card) return;
    markRow(highlightedIndex, false);
    highlightedIndex = newCardIndex;
    markRow(highlightedIndex, true);
    if (autoFollow) scrollToCurrentRow();
  }
  session.addEventListener('progress', onProgress);

  return () => {
    session.removeEventListener('progress', onProgress);
  };
}
