export function renderPlayer(container, { session, onExit }) {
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
      </div>

      <div class="flex gap-3">
        <button data-role="pause-resume" class="flex-1 rounded-lg bg-slate-800 hover:bg-slate-700 py-3 font-medium">
          Pause
        </button>
        <button data-role="stop" class="flex-1 rounded-lg bg-red-700 hover:bg-red-600 py-3 font-medium">
          Stop
        </button>
      </div>
    </div>
  `;

  const counter = container.querySelector('[data-role="counter"]');
  const progressBar = container.querySelector('[data-role="progress-bar"]');
  const statusEl = container.querySelector('[data-role="status"]');
  const cardText = container.querySelector('[data-role="card-text"]');
  const pauseResumeBtn = container.querySelector('[data-role="pause-resume"]');
  const stopBtn = container.querySelector('[data-role="stop"]');

  function render({ index, total, status, card }) {
    const shown = total ? Math.min(index + 1, total) : 0;
    counter.textContent = `Card ${shown} / ${total}`;
    progressBar.style.width = `${total ? (shown / total) * 100 : 0}%`;
    statusEl.textContent = status;
    cardText.textContent = card ? card.front || card.back || '(no text)' : '';
    const isDone = status === 'finished' || status === 'stopped';
    pauseResumeBtn.textContent = status === 'paused' ? 'Resume' : 'Pause';
    pauseResumeBtn.disabled = isDone;
    pauseResumeBtn.classList.toggle('opacity-50', isDone);
    stopBtn.disabled = isDone;
    stopBtn.classList.toggle('opacity-50', isDone);
  }

  session.addEventListener('progress', (event) => render(event.detail));

  pauseResumeBtn.addEventListener('click', () => {
    if (session.status === 'paused') session.resume();
    else session.pause();
  });

  stopBtn.addEventListener('click', () => {
    session.stop();
    onExit();
  });

  render({ index: 0, total: session.queue.length, status: session.status, card: session.queue[0] });
}
