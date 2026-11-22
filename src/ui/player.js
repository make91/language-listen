import { renderBrowse } from './browse.js';
import { readingLine, readingVisible } from './reading.js';
import { setBackHandler } from './backButton.js';
import { escapeHtml } from './escapeHtml.js';

// credit: the deck's description (a catalogue deck's Tatoeba licence credit), shown small at the bottom.
function renderMainView(container, { session, onExit, onBrowse, credit = '' }) {
  container.innerHTML = `
    <div class="space-y-6">
      <div>
        <p data-role="counter" class="text-sm text-slate-400"></p>
        <div class="mt-2 h-2 rounded-full bg-slate-800 overflow-hidden">
          <div data-role="progress-bar" class="h-full bg-emerald-500 transition-all" style="width:0%"></div>
        </div>
      </div>

      <div class="rounded-xl bg-slate-900 border border-slate-800 px-6 py-10 text-center">
        <p data-role="status" class="text-sm uppercase tracking-wide text-slate-500"></p>
        <p data-role="card-text" class="mt-3 text-lg font-medium"></p>
        <p data-role="reading-prompt" class="mt-1 text-sm text-emerald-300/80 whitespace-pre-line"></p>
        <p data-role="answer-text" class="mt-2 text-base text-slate-400"></p>
        <p data-role="reading-answer" class="mt-1 text-sm text-emerald-300/80 whitespace-pre-line"></p>
      </div>

      <div class="flex gap-3">
        <button data-role="pause-resume" class="flex-1 rounded-lg bg-slate-800 hover:bg-slate-700 py-3 font-medium">
          Pause
        </button>
        <button data-role="next" class="flex-1 rounded-lg bg-slate-800 hover:bg-slate-700 py-3 font-medium">
          Next
        </button>
        <button data-role="stop" class="flex-1 rounded-lg bg-red-700 hover:bg-red-600 py-3 font-medium">
          Stop
        </button>
      </div>

      <button data-role="browse" class="w-full rounded-lg border border-dashed border-slate-700 py-3 text-sm text-slate-400 hover:border-slate-500 hover:text-slate-300">
        Browse all cards · jump to any point
      </button>
      ${credit ? `<p class="text-xs text-slate-500">${escapeHtml(credit)}</p>` : ''}
    </div>
  `;

  const counter = container.querySelector('[data-role="counter"]');
  const progressBar = container.querySelector('[data-role="progress-bar"]');
  const statusEl = container.querySelector('[data-role="status"]');
  const cardText = container.querySelector('[data-role="card-text"]');
  const answerTextEl = container.querySelector('[data-role="answer-text"]');
  const readingEls = {
    prompt: container.querySelector('[data-role="reading-prompt"]'),
    answer: container.querySelector('[data-role="reading-answer"]'),
  };
  const pauseResumeBtn = container.querySelector('[data-role="pause-resume"]');
  const nextBtn = container.querySelector('[data-role="next"]');
  const stopBtn = container.querySelector('[data-role="stop"]');
  const browseBtn = container.querySelector('[data-role="browse"]');

  function render({ index, total, status, card, phase, promptText, answerText }) {
    const shown = total ? Math.min(index + 1, total) : 0;
    counter.textContent = `Card ${shown} / ${total}`;
    progressBar.style.width = `${total ? (shown / total) * 100 : 0}%`;
    statusEl.textContent = status;
    cardText.textContent = card ? promptText || answerText || '(no text)' : '';
    // The answer side only appears once the thinking pause is over, matching
    // when its audio/TTS actually plays — not spoiled up front.
    answerTextEl.textContent = card && phase === 'answer' ? answerText : '';
    const line = readingLine(session.settings);
    const reading = card?.reading && readingVisible(session.settings, phase) ? card.reading : '';
    readingEls.prompt.textContent = line === 'prompt' ? reading : '';
    readingEls.answer.textContent = line === 'answer' ? reading : '';
    const isDone = status === 'finished' || status === 'stopped';
    pauseResumeBtn.textContent = status === 'paused' ? 'Resume' : 'Pause';
    pauseResumeBtn.disabled = isDone;
    pauseResumeBtn.classList.toggle('opacity-50', isDone);
    const isLastCard = session.currentCardIndex >= session.queue.length - 1;
    nextBtn.disabled = isDone || isLastCard;
    nextBtn.classList.toggle('opacity-50', isDone || isLastCard);
    stopBtn.disabled = isDone;
    stopBtn.classList.toggle('opacity-50', isDone);
  }

  function onProgress(event) {
    render(event.detail);
  }
  session.addEventListener('progress', onProgress);

  pauseResumeBtn.addEventListener('click', () => {
    if (session.status === 'paused') session.resume();
    else session.pause();
  });

  // Skips the rest of the current card (including its target-sentence
  // repeat, if enabled) and moves straight to the next one — e.g. for a
  // sentence that's too easy or one you don't need right now.
  nextBtn.addEventListener('click', () => {
    session.jumpToCard(session.currentCardIndex + 1);
  });

  stopBtn.addEventListener('click', () => {
    session.stop();
    onExit();
  });

  browseBtn.addEventListener('click', onBrowse);

  render(session.currentProgress());

  return () => session.removeEventListener('progress', onProgress);
}

export function renderPlayer(container, { session, onExit, credit = '' }) {
  let teardown = () => {};

  function showMain() {
    teardown();
    // Back must not stop a session that is meant to run hands-free: it sends the app to the background.
    setBackHandler(null);
    teardown = renderMainView(container, { session, onExit, onBrowse: showBrowse, credit });
  }

  function showBrowse() {
    teardown();
    setBackHandler(showMain);
    teardown = renderBrowse(container, { session, onBack: showMain, onExit });
  }

  showMain();
}
