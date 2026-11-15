import { escapeHtml } from './escapeHtml.js';
import { loadPreferences, savePreferences } from './preferences.js';

function actionMarkup(isCurrent) {
  return isCurrent
    ? '<span data-role="badge" class="shrink-0 text-xs rounded-full bg-emerald-600/20 text-emerald-400 px-3 py-1">Playing</span>'
    : '<button data-role="start-here" class="shrink-0 text-xs rounded-full border border-slate-700 px-3 py-1 hover:border-slate-500">Start here</button>';
}

function renderRow(session, card, index, currentIndex, hideUpcoming, phase) {
  const { promptText, answerText } = session.textForCard(card);
  const isCurrent = index === currentIndex;
  // The current row's answer isn't revealed until playback actually reaches
  // the answer phase — matching the main player view, where the native text
  // only appears once its audio starts (see player.js's phase === 'answer' check).
  const blurBack = hideUpcoming && (index > currentIndex || (isCurrent && phase !== 'answer'));

  return `
    <div
      data-row-index="${index}"
      class="rounded-lg border px-4 py-3 flex items-start justify-between gap-3 ${isCurrent ? 'border-emerald-500 bg-slate-800' : 'border-slate-800 bg-slate-900'}"
    >
      <div class="flex gap-3 flex-1 min-w-0">
        <span class="text-xs text-slate-500 w-10 shrink-0 pt-0.5">${index + 1}</span>
        <div class="min-w-0">
          <p class="break-words ${isCurrent ? 'font-semibold' : ''}">${escapeHtml(promptText) || '(no text)'}</p>
          <p data-role="back-text" class="text-sm text-slate-400 break-words ${blurBack ? 'blur-sm select-none' : ''}">${escapeHtml(answerText)}</p>
        </div>
      </div>
      <div data-role="action" class="pt-0.5">${actionMarkup(isCurrent)}</div>
    </div>
  `;
}

export function renderBrowse(container, { session, onBack, onExit }) {
  const prefs = loadPreferences();
  let hideUpcoming = prefs.hideUpcomingTranslations ?? true;
  const total = session.queue.length;
  const { index: initialIndex, status: initialStatus, phase: initialPhase, promptText: initialPrompt, answerText: initialAnswer } =
    session.currentProgress();
  let highlightedIndex = session.currentCardIndex;
  let currentPhase = initialPhase;

  container.innerHTML = `
    <div class="pb-28">
      <div data-role="sticky-top" class="sticky top-[var(--safe-top)] z-10 -mx-4 px-4 pt-1 pb-3 space-y-3 bg-slate-950 border-b border-slate-800">
        <div class="flex items-center justify-between gap-3">
          <p data-role="header" class="text-sm text-slate-400">Browsing · card ${highlightedIndex + 1} / ${total}</p>
          <button data-role="back-to-card" class="text-sm rounded-lg border border-slate-700 px-3 py-1.5 hover:border-slate-500">
            Back to card
          </button>
        </div>

        <div class="h-1.5 rounded-full bg-slate-800 overflow-hidden">
          <div data-role="progress-bar" class="h-full bg-emerald-500" style="width:${total ? ((highlightedIndex + 1) / total) * 100 : 0}%"></div>
        </div>

        <div class="flex gap-2">
          <input
            data-role="jump-input"
            type="number"
            min="1"
            max="${total}"
            placeholder="Jump to card number (1-${total})"
            class="flex-1 rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-sm"
          />
          <button data-role="jump-go" class="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 text-sm font-medium">Go</button>
        </div>

        <label class="inline-flex items-center gap-2 text-xs rounded-full border px-3 py-1.5 cursor-pointer ${hideUpcoming ? 'border-emerald-600 text-emerald-400' : 'border-slate-700 text-slate-400'}">
          <input data-role="hide-toggle" type="checkbox" class="hidden" ${hideUpcoming ? 'checked' : ''} />
          Translations ahead ${hideUpcoming ? 'hidden' : 'shown'}
        </label>
      </div>

      <div data-role="list" class="space-y-2 pt-4">
        ${session.queue.map((card, index) => renderRow(session, card, index, highlightedIndex, hideUpcoming, currentPhase)).join('')}
      </div>
    </div>

    <button
      data-role="jump-to-current"
      class="hidden fixed bottom-[calc(6rem+var(--safe-bottom))] left-1/2 -translate-x-1/2 z-20 rounded-full bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-sm font-medium shadow-lg"
    >
      ↓ Jump to current card
    </button>

    <div class="fixed bottom-0 left-0 right-0 border-t border-slate-800 bg-slate-950/95 backdrop-blur px-4 pt-3 pb-[calc(0.75rem+var(--safe-bottom))]">
      <div class="mx-auto max-w-lg flex items-center gap-3">
        <div class="min-w-0 flex-1">
          <p data-role="mini-text" class="truncate text-sm font-medium"></p>
          <p data-role="mini-sub" class="truncate text-xs text-slate-500"></p>
        </div>
        <button data-role="mini-pause" class="shrink-0 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 text-sm font-medium">Pause</button>
        <button data-role="mini-stop" class="shrink-0 rounded-lg bg-red-700 hover:bg-red-600 px-3 py-2 text-sm font-medium">Stop</button>
      </div>
    </div>
  `;

  const list = container.querySelector('[data-role="list"]');
  const header = container.querySelector('[data-role="header"]');
  const progressBar = container.querySelector('[data-role="progress-bar"]');
  const jumpInput = container.querySelector('[data-role="jump-input"]');
  const hideToggleLabel = container.querySelector('[data-role="sticky-top"] label');
  const hideToggleInput = container.querySelector('[data-role="hide-toggle"]');
  const miniText = container.querySelector('[data-role="mini-text"]');
  const miniSub = container.querySelector('[data-role="mini-sub"]');
  const miniPause = container.querySelector('[data-role="mini-pause"]');
  const miniStop = container.querySelector('[data-role="mini-stop"]');
  const jumpToCurrentBtn = container.querySelector('[data-role="jump-to-current"]');

  function renderMiniPlayer({ status, phase, promptText, answerText }) {
    miniText.textContent = promptText || answerText || '(no text)';
    // Before the answer phase, there's nothing meaningful to show here yet —
    // not the session status, which is just noise (the Pause/Resume button
    // already reflects that).
    miniSub.textContent = phase === 'answer' ? answerText : '';
    miniPause.textContent = status === 'paused' ? 'Resume' : 'Pause';
  }
  renderMiniPlayer({ status: initialStatus, phase: initialPhase, promptText: initialPrompt, answerText: initialAnswer });

  // Only auto-scroll to the current card while the user hasn't manually
  // scrolled elsewhere — otherwise every natural card advance would yank
  // their view back, making it impossible to freely browse while playback
  // keeps going. ignoreNextScroll distinguishes our own scrollIntoView calls
  // from the user's own scrolling (both fire a 'scroll' event).
  let autoFollow = true;
  let ignoreNextScroll = false;

  function scrollToCurrentRow() {
    ignoreNextScroll = true;
    container.querySelector(`[data-row-index="${highlightedIndex}"]`)?.scrollIntoView({ block: 'center' });
  }
  scrollToCurrentRow();

  function handleUserScroll() {
    if (ignoreNextScroll) {
      ignoreNextScroll = false;
      return;
    }
    if (!autoFollow) return;
    autoFollow = false;
    jumpToCurrentBtn.classList.remove('hidden');
  }
  window.addEventListener('scroll', handleUserScroll);

  jumpToCurrentBtn.addEventListener('click', () => {
    autoFollow = true;
    jumpToCurrentBtn.classList.add('hidden');
    scrollToCurrentRow();
  });

  container.querySelector('[data-role="back-to-card"]').addEventListener('click', onBack);

  function jumpTo(cardIndex) {
    if (Number.isNaN(cardIndex) || cardIndex < 0 || cardIndex >= total) return;
    session.jumpToCard(cardIndex);
    onBack();
  }

  container.querySelector('[data-role="jump-go"]').addEventListener('click', () => {
    jumpTo(Number(jumpInput.value) - 1);
  });
  jumpInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') jumpTo(Number(jumpInput.value) - 1);
  });

  list.addEventListener('click', (event) => {
    const startHereBtn = event.target.closest('[data-role="start-here"]');
    if (!startHereBtn) return;
    const row = startHereBtn.closest('[data-row-index]');
    jumpTo(Number(row.dataset.rowIndex));
  });

  hideToggleInput.addEventListener('change', () => {
    hideUpcoming = hideToggleInput.checked;
    savePreferences({ hideUpcomingTranslations: hideUpcoming });
    hideToggleLabel.textContent = '';
    hideToggleLabel.classList.toggle('border-emerald-600', hideUpcoming);
    hideToggleLabel.classList.toggle('text-emerald-400', hideUpcoming);
    hideToggleLabel.classList.toggle('border-slate-700', !hideUpcoming);
    hideToggleLabel.classList.toggle('text-slate-400', !hideUpcoming);
    hideToggleLabel.append(hideToggleInput, document.createTextNode(`Translations ahead ${hideUpcoming ? 'hidden' : 'shown'}`));
    list.innerHTML = session.queue.map((card, index) => renderRow(session, card, index, highlightedIndex, hideUpcoming, currentPhase)).join('');
  });

  miniPause.addEventListener('click', () => {
    if (session.status === 'paused') session.resume();
    else session.pause();
  });
  miniStop.addEventListener('click', () => {
    session.stop();
    onExit();
  });

  // Reveal (or re-hide) a row's native-language text to match the given
  // phase — only ever called for the currently-highlighted row, since past
  // rows are always shown and upcoming ones are always hidden regardless
  // of phase.
  function updateCurrentRowBlur(rowIndex, phase) {
    if (!hideUpcoming) return;
    const backText = container.querySelector(`[data-row-index="${rowIndex}"] [data-role="back-text"]`);
    backText?.classList.toggle('blur-sm', phase !== 'answer');
    backText?.classList.toggle('select-none', phase !== 'answer');
  }

  function onProgress(event) {
    const { status, phase, card, promptText, answerText } = event.detail;
    renderMiniPlayer({ status, phase, promptText, answerText });

    const isDone = status === 'finished' || status === 'stopped';
    miniPause.disabled = isDone;
    miniPause.classList.toggle('opacity-50', isDone);
    miniStop.disabled = isDone;
    miniStop.classList.toggle('opacity-50', isDone);

    const newCardIndex = session.currentCardIndex;
    currentPhase = phase;
    // Runs even when the card index hasn't changed — the prompt -> answer
    // transition within the same card is exactly when the native text
    // should be revealed.
    if (card) updateCurrentRowBlur(newCardIndex, phase);

    if (newCardIndex === highlightedIndex || !card) return;

    const oldRow = container.querySelector(`[data-row-index="${highlightedIndex}"]`);
    if (oldRow) {
      oldRow.classList.remove('border-emerald-500', 'bg-slate-800');
      oldRow.classList.add('border-slate-800', 'bg-slate-900');
      oldRow.querySelector('p.font-semibold')?.classList.remove('font-semibold');
      const action = oldRow.querySelector('[data-role="action"]');
      if (action) action.innerHTML = actionMarkup(false);
    }

    highlightedIndex = newCardIndex;
    const newRow = container.querySelector(`[data-row-index="${highlightedIndex}"]`);
    if (newRow) {
      newRow.classList.add('border-emerald-500', 'bg-slate-800');
      newRow.classList.remove('border-slate-800', 'bg-slate-900');
      newRow.querySelector('p')?.classList.add('font-semibold');
      const action = newRow.querySelector('[data-role="action"]');
      if (action) action.innerHTML = actionMarkup(true);
    }

    header.textContent = `Browsing · card ${highlightedIndex + 1} / ${total}`;
    progressBar.style.width = `${total ? ((highlightedIndex + 1) / total) * 100 : 0}%`;
    if (autoFollow) scrollToCurrentRow();
  }

  session.addEventListener('progress', onProgress);

  // The caller must invoke this before re-rendering something else into
  // `container` — otherwise these listeners keep firing against DOM nodes
  // that no longer exist, and re-entering Browse later would stack more of
  // them on top.
  return () => {
    session.removeEventListener('progress', onProgress);
    window.removeEventListener('scroll', handleUserScroll);
  };
}
