// The transcript: every card of the session, in its order, in a sheet over
// Listen (it was Browse). The current line is framed and marked Now, and it
// follows playback like lyrics until you scroll away. Translations ahead stay
// hidden until spoken, as they are on the card. Tap a line to play from it.
import { escapeHtml } from './escapeHtml.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { readingLine, readingHidesWithTranslation, isRevealed } from './reading.js';

// Rows built at once around the current card; the rest follow in batches of
// BATCH_ROWS while the list is already usable. Building every row of a
// 10,000-card deck in one go took over 8 s on a phone-speed CPU, nearly all of
// it laying out rows nobody could see (.browse-row's content-visibility in
// style.css now skips those).
const ROWS_BEFORE = 30;
const ROWS_AFTER = 120;
const BATCH_ROWS = 400;

const PHASE_WORDS = { prompt: 'Sentence', think: 'Think', answer: 'Answer', rest: 'Pause' };

function rowClass(isCurrent) {
  return `browse-row flex gap-3 px-2 py-2.5 rounded-lg ${isCurrent ? 'outline-2 outline-ink bg-sea' : 'border-b border-line'}`;
}

function renderRow(session, card, index, currentIndex, hideUpcoming, phase) {
  const { promptText, answerText } = session.textForCard(card);
  const isCurrent = index === currentIndex;
  // The current row's answer isn't revealed until playback reaches it, as on the card.
  const blurBack = hideUpcoming && (index > currentIndex || (isCurrent && !isRevealed(phase)));
  const { settings } = session;
  const showReading = card.reading && settings.readingDisplay !== 'off';
  const blurReading = blurBack && readingHidesWithTranslation(settings);
  const reading = (line) =>
    showReading && readingLine(settings) === line
      ? `<p class="card-text text-sm text-pet break-words whitespace-pre-line ${blurReading ? 'blur-sm select-none' : ''}" ${readingHidesWithTranslation(settings) ? 'data-blur-with-back' : ''}>${escapeHtml(card.reading)}</p>`
      : '';

  return `
    <button data-row-index="${index}" class="${rowClass(isCurrent)} w-full text-left" aria-label="Card ${index + 1}${isCurrent ? ', now playing' : ', play from here'}">
      <span data-role="num" class="w-12 shrink-0 pt-0.5 text-xs ${isCurrent ? 'font-bold' : 'muted'}">${isCurrent ? 'Now' : index + 1}</span>
      <span class="min-w-0 flex-1">
        <span class="block card-text break-words ${isCurrent ? 'font-semibold' : ''}">${escapeHtml(promptText) || '(no text)'}</span>
        ${reading('prompt')}
        <span data-blur-with-back class="block card-text text-sm muted break-words ${blurBack ? 'blur-sm select-none' : ''}">${escapeHtml(answerText)}</span>
        ${reading('answer')}
      </span>
    </button>
  `;
}

export function openTranscript(session) {
  return openSheet((body, close) => renderTranscript(body, { session, close }), { full: true, label: 'Transcript' });
}

function renderTranscript(container, { session, close }) {
  const prefs = loadPreferences();
  let hideUpcoming = prefs.hideUpcomingTranslations ?? true;
  const total = session.queue.length;
  let highlightedIndex = session.currentCardIndex;
  let currentPhase = session.currentProgress().phase;

  container.innerHTML = `
    <div class="flex flex-col flex-1 min-h-0">
      <div class="flex items-center justify-between gap-3">
        <h2 class="font-display text-2xl">Transcript</h2>
        <button data-role="close" class="icon-btn" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <form data-role="jump-form" class="flex gap-2">
          <input data-role="jump-input" type="number" inputmode="numeric" min="1" max="${total}" placeholder="Go to card #" aria-label="Go to card number, 1 to ${total}" class="field w-36" />
          <button class="btn btn-q btn-sm">Go</button>
        </form>
        <button data-role="hide-toggle" class="chip" aria-pressed="${hideUpcoming}">${icon('eye', 'w-4 h-4')}Translations ahead: ${hideUpcoming ? 'hidden' : 'shown'}</button>
      </div>
      <div data-role="list" class="ion-content-scroll-host mt-3 flex-1 min-h-0 overflow-y-auto overscroll-contain -mx-1 px-1"></div>
      <button data-role="jump-to-current" class="hidden self-center -mt-14 mb-2 btn btn-sm shadow-lg">↓ Back to now</button>
      <div class="flex items-center gap-3 border-t border-line pt-3">
        <p data-role="where" class="flex-1 text-sm font-semibold"></p>
        <button data-role="replay" class="icon-btn" aria-label="Replay">${icon('replay', 'w-6 h-6')}</button>
        <button data-role="pause-resume" class="grid place-items-center w-16 h-12 rounded-xl bg-sig text-onsig"></button>
        <button data-role="next" class="icon-btn" aria-label="Next card">${icon('next', 'w-6 h-6')}</button>
      </div>
    </div>
  `;

  const $ = (role) => container.querySelector(`[data-role="${role}"]`);
  const list = $('list');
  const jumpToCurrentBtn = $('jump-to-current');

  // Builds the rows around the current card now, and the rest in batches
  // afterwards (alternately below and above). Rows are rendered from the live
  // state when their batch runs, so a card that advanced meanwhile still shows
  // correctly. A newer call (or closing the sheet) stops an older one's batches.
  let renderGeneration = 0;
  function renderList() {
    const generation = ++renderGeneration;
    const rows = (from, to) => {
      let html = '';
      for (let i = from; i < to; i++) html += renderRow(session, session.queue[i], i, highlightedIndex, hideUpcoming, currentPhase);
      return html;
    };
    let start = Math.max(0, highlightedIndex - ROWS_BEFORE);
    let end = Math.min(total, highlightedIndex + ROWS_AFTER);
    list.innerHTML = rows(start, end);

    let below = true;
    function nextBatch() {
      if (generation !== renderGeneration || (start === 0 && end === total)) return;
      if ((below && end < total) || start === 0) {
        const to = Math.min(total, end + BATCH_ROWS);
        list.insertAdjacentHTML('beforeend', rows(end, to));
        end = to;
      } else {
        // Rows added above push the visible ones down; scroll by the same
        // amount so the view stays put.
        const from = Math.max(0, start - BATCH_ROWS);
        const anchor = list.firstElementChild;
        const topBefore = anchor.getBoundingClientRect().top;
        list.insertAdjacentHTML('afterbegin', rows(from, start));
        const shift = anchor.getBoundingClientRect().top - topBefore;
        if (shift) list.scrollBy(0, shift);
        start = from;
      }
      below = !below;
      setTimeout(nextBatch, 0);
    }
    setTimeout(nextBatch, 0);
  }

  function renderControls({ status, phase }) {
    const paused = status === 'paused';
    $('pause-resume').innerHTML = icon(paused ? 'play' : 'pause', 'w-7 h-7');
    $('pause-resume').setAttribute('aria-label', paused ? 'Resume' : 'Pause');
    $('where').textContent = `${paused ? 'Paused' : PHASE_WORDS[phase] ?? ''} · card ${session.currentCardIndex + 1}`;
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
    // Only the list scrolls: scrollIntoView would also scroll the sheet's own
    // wrapper (Ionic's), sliding the whole transcript up out of its sheet.
    // Rows off screen take their real height only once drawn (content-visibility),
    // so it centres again once the rows around it have theirs.
    const centre = () => {
      const row = list.querySelector(`[data-row-index="${highlightedIndex}"]`);
      if (!row) return;
      const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTop += offset - (list.clientHeight - row.offsetHeight) / 2;
    };
    centre();
    // The rows drawn around it change their heights a frame or two later; a
    // user who has scrolled away meanwhile keeps their place.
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
  $('close').addEventListener('click', close);

  // Reveal (or re-hide) the current row's translation to match the phase.
  function updateCurrentRowBlur(rowIndex, phase) {
    if (!hideUpcoming) return;
    for (const el of list.querySelectorAll(`[data-row-index="${rowIndex}"] [data-blur-with-back]`)) {
      el.classList.toggle('blur-sm', !isRevealed(phase));
      el.classList.toggle('select-none', !isRevealed(phase));
    }
  }

  function markRow(index, current) {
    const row = list.querySelector(`[data-row-index="${index}"]`);
    if (!row) return;
    row.className = `${rowClass(current)} w-full text-left`;
    const num = row.querySelector('[data-role="num"]');
    num.textContent = current ? 'Now' : String(index + 1);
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
    renderGeneration++; // stops any batches still to come
  };
}
