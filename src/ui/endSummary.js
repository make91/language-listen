// The end of a session: a short close over Decks. How many cards and minutes,
// why it ended, where the next session starts, and the last sentence heard.
// Keep going is the main action. After the 10-minute pause limit there is no
// summary: the session just closes, and Decks offers Resume.
import { escapeHtml } from './escapeHtml.js';
import { SEP } from './sep.js';
import { icon } from './icons.js';
import { openSheet } from './sheet.js';
import { minutes } from './listen.js';
import { loadResumeCardIndex } from '../session/progress.js';

const WHY = {
  finished: 'You reached the end of the deck.',
  sleep: 'The sleep timer stopped it.',
  end: '',
};

// session: the ended session. deck: {name}. onKeepGoing(): start again where it stopped.
export function openEndSummary(session, deck, { onKeepGoing, onClose = null }) {
  const stats = session.sessionStats();
  const reason = session.endReason ?? 'end';
  const finished = reason === 'finished';
  const total = session.queue.length;
  const next = finished ? null : loadResumeCardIndex(session.resumeKey);
  const lastIndex = Math.min(Math.max(session.currentCardIndex - (finished ? 1 : 0), 0), total - 1);
  const last = session.queue[lastIndex];
  const nextText = finished
    ? session.settings.order === 'random'
      ? 'Next time: a new shuffle, from the start.'
      : 'Next time starts from card 1.'
    : typeof next === 'number'
      ? `Next time: card ${(next + 1).toLocaleString('en-US')}${session.settings.order === 'random' ? ' of this shuffle' : ''}.`
      : '';

  return openSheet(
    (body, close) => {
      body.innerHTML = `
        <div class="space-y-4">
          <div class="flex items-start justify-between gap-3">
            <div>
              <p class="label">${escapeHtml(deck.name)}</p>
              <h2 class="font-display text-[28px] leading-tight">${stats.heard} card${stats.heard === 1 ? '' : 's'}${SEP}${minutes(stats.listenedMs)} min</h2>
            </div>
            <button data-role="close" class="icon-btn shrink-0" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
          </div>
          ${WHY[reason] ? `<p>${WHY[reason]}</p>` : ''}
          ${stats.replayed ? `<p class="text-sm muted">Replayed ${stats.replayed} time${stats.replayed === 1 ? '' : 's'}.</p>` : ''}
          ${
            last && stats.heard
              ? `<div class="rounded-xl bg-sea p-3">
                  <p class="text-xs muted">Last sentence</p>
                  <p class="card-text font-semibold">${escapeHtml(last.front)}</p>
                  <p class="card-text text-sm muted">${escapeHtml(last.back)}</p>
                </div>`
              : ''
          }
          ${nextText ? `<p class="text-sm font-semibold">${nextText} Your place is saved.</p>` : ''}
          <button data-role="keep-going" class="btn w-full">${icon('play', 'w-5 h-5')}${finished ? 'Listen again' : 'Keep going'}</button>
          <button data-role="done" class="btn btn-q w-full">Done</button>
        </div>`;
      body.querySelector('[data-role="close"]').addEventListener('click', close);
      body.querySelector('[data-role="done"]').addEventListener('click', close);
      body.querySelector('[data-role="keep-going"]').addEventListener('click', () => {
        close();
        onKeepGoing();
      });
    },
    { label: 'Session ended', onClose }
  );
}
