// Listen: the player. The card, where in the card we are, and the three
// controls the thumb also finds on the lock screen, in the same order:
// Replay · Pause · Next. End is in the top bar, away from them, and isn't red,
// because ending never loses your place. No position in the whole deck here
// (decided 2026-12-17): this session's cards and minutes instead.
import { icon } from './icons.js';
import { escapeHtml } from './escapeHtml.js';
import { SEP } from './sep.js';
import { readingLine, readingVisible, isRevealed } from './reading.js';
import { openSheet } from './sheet.js';
import { openTranscript } from './transcript.js';
import { loadPreferences, savePreferences } from './preferences.js';
import { isNative } from '../native/playback.js';
import { hintDue, dismissHint } from './hints.js';
import { offerPlayApp, PLAY_URL } from './playStore.js';

// Sets or clears an element's lang (cleared, it reads as the page's English).
function setLang(el, lang) {
  if (lang) el.lang = lang;
  else el.removeAttribute('lang');
}

export const SLEEP_CHOICES = [15, 30, 45, 60, 90];

export function minutes(ms) {
  return Math.max(0, Math.round(ms / 60_000));
}

// "This session: 18 cards · 9 min"
// HTML: the dot gets room of its own, so "3 cards · 2 min" doesn't run together.
export function sessionLine(stats) {
  const n = stats.heard;
  return `${n} card${n === 1 ? '' : 's'}<span class="mx-2 muted" aria-hidden="true">·</span>${minutes(stats.listenedMs)} min`;
}

function sleepText(sleep) {
  if (!sleep) return '';
  if (sleep.fired) return 'Stopping after this card';
  return `Stops in ${Math.max(1, Math.ceil(sleep.remainingMs / 60_000))} min`;
}

const PAUSE_REASONS = {
  headphones: 'headphones disconnected',
  call: 'a call or another app',
  audio: 'another app is playing',
};

// The phases of one card, in words; Think and Pause only when they last.
function phases(settings) {
  const list = [['prompt', 'Sentence']];
  if (settings.thinkingMs > 0) list.push(['think', 'Think']);
  list.push(['answer', settings.direction === 'target-only' ? 'Shown' : 'Answer']);
  if (settings.pauseMs > 0) list.push(['rest', 'Pause']);
  return list;
}

// Where the current phase stands, kept per session so a Listen opened again
// (back from Decks) carries on rather than starting the fill over:
// {key, startedAt, pausedAt, pausedMs}. Only this page's clock: a phase that
// began before the app was reopened starts from its beginning.
const phaseClocks = new WeakMap();

// How long a start may take before Listen says the voice is still getting ready.
const PREPARING_NOTICE_MS = 700;

function phaseClock(session, key, paused) {
  const now = performance.now();
  let clock = phaseClocks.get(session);
  if (!clock || clock.key !== key) {
    clock = { key, startedAt: now, pausedAt: paused ? now : null, pausedMs: 0 };
    phaseClocks.set(session, clock);
  } else if (paused && clock.pausedAt === null) {
    clock.pausedAt = now;
  } else if (!paused && clock.pausedAt !== null) {
    clock.pausedMs += now - clock.pausedAt;
    clock.pausedAt = null;
  }
  return clock;
}

function elapsedMs(clock) {
  return (clock.pausedAt ?? performance.now()) - clock.startedAt - clock.pausedMs;
}

// The current phase's bar shows its progress, quietly: Think and Pause (timed
// silences) fill over their length; Sentence and Answer, spoken for as long
// as the voice takes, which isn't known beforehand, breathe instead.
function rail(settings, phase, elapsed) {
  const list = phases(settings);
  const at = list.findIndex(([key]) => key === phase);
  const timedMs = { think: settings.thinkingMs, rest: settings.pauseMs };
  return list
    .map(([key, label], i) => {
      const current = i === at;
      const done = at >= 0 && i < at;
      const labelHtml = `<span class="text-xs ${current ? 'font-bold text-ink' : 'font-semibold muted'}">${label}${current ? ' ●' : ''}</span>`;
      if (current && timedMs[key] > 0) {
        const ms = timedMs[key];
        return `<div class="flex-1 pt-2.5 relative">
          <div class="rail-track"><div class="rail-fill" style="animation-duration:${ms}ms;animation-delay:${-Math.min(elapsed, ms)}ms"></div></div>
          ${labelHtml}
        </div>`;
      }
      const line = current ? 'border-t-[5px] border-ink rail-speaking' : done ? 'border-t-4 border-ink2' : 'border-t-4 border-line';
      // Dotted: a timed silence (Think, Pause); solid: something spoken.
      const dotted = (key === 'think' || key === 'rest') && !current ? 'border-dotted' : '';
      return `<div class="flex-1 pt-2.5 ${line} ${dotted}">${labelHtml}</div>`;
    })
    .join('');
}

// session: a SessionManager (or the native one). deck: {name, tile}.
// onDecks(): back to Decks, the session keeps playing. onTuning(): open Tuning.
// onEnded(session): the session is over (End, the deck's end, the sleep timer).
// inColumn: Listen is one column of several (layout.js), the transcript beside
// it, so its controls stay at the column's foot rather than the screen's and
// there is no Transcript button. decksShown: the decks are on screen beside it
// already, so no way back to them is needed either.
export function renderListen(container, { session, deck, onDecks, onTuning, onEnded, inColumn = false, decksShown = false }) {
  container.innerHTML = `
    <div class="flex flex-col ${inColumn ? 'flex-1 pb-6' : 'min-h-[calc(100dvh-var(--safe-top)-var(--safe-bottom)-2rem)] pb-44'}">
      <div class="flex items-center gap-2 pt-1">
        ${
          decksShown
            ? '<span class="mr-auto"></span>'
            : `<button data-role="to-decks" class="flex items-center gap-1 min-h-12 -ml-1 pr-2 mr-auto font-semibold">
          ${icon('chevron', 'w-6 h-6 shrink-0 rotate-180')}Decks
        </button>`
        }
        <button data-role="timer" class="icon-btn flex items-center justify-center w-auto min-w-12 px-2 gap-1 font-bold" aria-label="Sleep timer">${icon('timer', 'w-6 h-6')}<span data-role="timer-min" class="empty:hidden"></span></button>
        <button data-role="end" class="btn btn-o btn-sm">End</button>
        <button data-role="tuning" class="icon-btn" aria-label="Tuning">${icon('tune', 'w-6 h-6')}</button>
      </div>
      <!-- The deck's name gets a row of its own (2026-12-18), so a long one shows far more than beside the buttons; past the row it ends in "…". -->
      <!-- The screen's heading, for TalkBack's jump-by-heading; padded to a 48 px target, the negative margin keeps the layout. -->
      <h1>${
        decksShown
          ? `<span class="block py-1 font-display text-xl leading-tight truncate">${escapeHtml(deck.name)}</span>`
          : `<button data-role="deck-name" class="block w-full -my-2 py-3 text-left font-display text-xl leading-tight truncate" aria-label="Decks: ${escapeHtml(deck.name)}">${escapeHtml(deck.name)}</button>`
      }</h1>

      <div class="mt-4 flex items-baseline justify-between gap-3 text-sm">
        <p class="flex items-baseline gap-2.5"><span class="muted">This session</span><span data-role="counts" class="font-semibold"></span></p>
        <p data-role="status" class="font-semibold"></p>
      </div>
      <div data-role="rail" class="mt-4 flex gap-3" aria-hidden="true"></div>

      <div data-role="paused-note" class="hidden mt-4 flex gap-3 rounded-xl bg-sea px-4 py-3" role="status">
        ${icon('pause', 'w-5 h-5 shrink-0 mt-0.5')}
        <div><p data-role="paused-title" class="font-semibold"></p>${
          isNative ? '<p class="text-sm muted">Ends by itself after 10 minutes. Your place is saved.</p>' : ''
        }</div>
      </div>

      ${
        isNative && hintDue('lock-phone')
          ? `<div data-role="lock-hint" class="mt-4 flex gap-3 rounded-xl border-2 border-pet px-4 py-3">
              ${icon('lock', 'w-5 h-5 shrink-0 mt-0.5 text-pet')}
              <div class="min-w-0 flex-1">
                <p class="font-semibold">You can lock the phone now</p>
                <p class="text-sm muted">It keeps playing with the screen off. Pause or skip from the lock screen or your headphones.</p>
                <button data-role="lock-hint-ok" class="btn btn-o btn-sm mt-2">Got it</button>
              </div>
            </div>`
          : ''
      }
      ${
        // The website's counterpart: where its limit shows, the app that doesn't have it.
        offerPlayApp() && hintDue('play-app')
          ? `<div data-role="play-hint" class="mt-4 flex gap-3 rounded-xl border-2 border-pet px-4 py-3">
              ${icon('lock', 'w-5 h-5 shrink-0 mt-0.5 text-pet')}
              <div class="min-w-0 flex-1">
                <p class="font-semibold">Listening with the screen off?</p>
                <p class="text-sm muted">On Android, the app keeps playing with the screen off. Pause or skip from the lock screen or your headphones.</p>
                <div class="mt-2 flex flex-wrap gap-2">
                  <a href="${PLAY_URL}" target="_blank" rel="noopener" class="btn btn-sm">Get it on Google Play</a>
                  <button data-role="play-hint-ok" class="btn btn-o btn-sm">Got it</button>
                </div>
              </div>
            </div>`
          : ''
      }

      <!-- Not a live region: TalkBack would read each sentence over the app's own speech. -->
      <div class="mt-8 space-y-3">
        <p data-role="card-text" class="card-text text-[28px] leading-tight font-semibold break-words"></p>
        <p data-role="reading-prompt" class="card-text text-[17px] text-pet whitespace-pre-line"></p>
        <p data-role="answer-text" class="card-text text-xl border-l-[3px] pl-3 break-words"></p>
        <p data-role="reading-answer" class="card-text text-[17px] text-pet whitespace-pre-line"></p>
      </div>
      <p data-role="sleep-note" class="mt-6 text-sm font-semibold"></p>
    </div>

    <div class="${inColumn ? 'sticky' : 'fixed left-0 right-0'} bottom-0 z-20 bg-bg/95 backdrop-blur border-t border-line pb-[var(--safe-bottom)]">
      <div class="mx-auto max-w-lg px-4 pt-4 ${inColumn ? 'pb-4' : 'pb-2'} flex items-center justify-between gap-4">
        <button data-role="replay" class="grid place-items-center w-16 h-16 rounded-2xl border-[1.5px] border-ink text-xs font-bold leading-tight" aria-keyshortcuts="ArrowLeft">${icon('replay', 'w-7 h-7')}Replay</button>
        <button data-role="pause-resume" class="flex flex-col items-center justify-center gap-0.5 w-24 h-24 rounded-full bg-sig text-onsig text-xs font-bold shadow-[inset_0_-4px_0_rgba(0,0,0,0.15)]" aria-keyshortcuts="Space"></button>
        <button data-role="next" class="grid place-items-center w-16 h-16 rounded-2xl border-[1.5px] border-ink text-xs font-bold leading-tight disabled:opacity-40 disabled:border-dashed" aria-keyshortcuts="ArrowRight">${icon('next', 'w-7 h-7')}Next</button>
      </div>
      ${inColumn ? '' : `<button data-role="transcript" class="mx-auto mb-1 flex items-center gap-2 min-h-12 px-4 text-sm font-semibold">${icon('list', 'w-5 h-5')}Transcript</button>`}
    </div>
  `;

  const $ = (role) => container.querySelector(`[data-role="${role}"]`);
  const pauseBtn = $('pause-resume');
  $('play-hint-ok')?.addEventListener('click', () => {
    dismissHint('play-app');
    $('play-hint').remove();
  });
  $('lock-hint-ok')?.addEventListener('click', () => {
    dismissHint('lock-phone');
    $('lock-hint').remove();
  });
  let ended = false;
  // A slow start (the Android app's engine connecting, the first sentence being rendered) says so, but only once
  // it has lasted PREPARING_NOTICE_MS: a quick start shows nothing rather than a flicker.
  let preparingSince = null;
  let preparingTimer = null;

  function render(progress = session.currentProgress()) {
    const { status, card, phase, promptText, answerText } = progress;
    const stats = session.sessionStats();
    $('counts').innerHTML = sessionLine(stats);
    const preparing = session.preparing();
    if (!preparing) {
      preparingSince = null;
      clearTimeout(preparingTimer);
    } else if (preparingSince === null) {
      preparingSince = performance.now();
      preparingTimer = setTimeout(() => container.isConnected && render(), PREPARING_NOTICE_MS);
    }
    const slowStart = preparing && performance.now() - preparingSince >= PREPARING_NOTICE_MS - 20;
    // In the word's place, about its width, so nothing around it moves.
    const statusEl = $('status');
    if (slowStart) {
      if (!statusEl.querySelector('.prep-bar')) {
        statusEl.innerHTML = '<span class="prep-bar" role="progressbar" aria-label="Getting the voice ready"></span>';
      }
    } else {
      statusEl.textContent = status === 'paused' ? 'Paused' : status === 'running' ? 'Playing' : status === 'idle' ? '' : 'Ended';
    }
    // Redrawn only when the phase or the card changes, so pausing holds the fill where it is.
    const { thinkingMs, pauseMs, direction } = session.settings;
    const railKey = `${session.currentCardIndex}|${phase}|${thinkingMs}|${pauseMs}|${direction}`;
    // Nothing to hear yet: the fill waits for the sound.
    const clock = phaseClock(session, railKey, status !== 'running' || preparing);
    const railEl = $('rail');
    if (railEl.dataset.key !== railKey) {
      railEl.dataset.key = railKey;
      railEl.innerHTML = rail(session.settings, phase, elapsedMs(clock));
    }
    railEl.classList.toggle('rail-paused', status !== 'running' || preparing);

    // A sentence with only a recording has no text to show; the answer's text waits for its turn below.
    // Each side carries its language, so TalkBack reads it in that language; the English placeholders do not.
    const langs = card ? session.textForCard(card) : {};
    const cardText = $('card-text');
    cardText.textContent = card ? promptText || '(a recording, no text)' : '';
    setLang(cardText, promptText ? langs.promptLang : '');
    const revealed = isRevealed(phase);
    const answer = $('answer-text');
    setLang(answer, card && revealed ? langs.answerLang : '');
    if (card && revealed) {
      answer.textContent = answerText;
      answer.className = 'card-text text-xl border-l-[3px] border-ink pl-3 break-words';
    } else {
      answer.textContent = card ? (session.settings.direction === 'target-only' ? 'Shown after the pause' : 'Translation after the pause') : '';
      answer.className = 'card-text text-base border-l-[3px] border-dotted border-line pl-3 muted';
    }
    const line = readingLine(session.settings);
    const reading = card?.reading && readingVisible(session.settings, phase) ? card.reading : '';
    $('reading-prompt').textContent = line === 'prompt' ? reading : '';
    $('reading-answer').textContent = line === 'answer' ? reading : '';

    const paused = status === 'paused';
    pauseBtn.innerHTML = `${icon(paused ? 'play' : 'pause', 'w-10 h-10')}${paused ? 'Resume' : 'Pause'}`;
    pauseBtn.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
    const note = $('paused-note');
    note.classList.toggle('hidden', !paused);
    if (paused) {
      const reason = PAUSE_REASONS[session.pauseReason?.()];
      $('paused-title').textContent = reason ? `Paused${SEP}${reason}` : 'Paused';
    }
    const isLastCard = session.currentCardIndex >= session.queue.length - 1;
    $('next').disabled = isLastCard;

    const sleep = session.sleepState();
    $('sleep-note').textContent = sleepText(sleep);
    $('timer-min').textContent = sleep && !sleep.fired ? `${Math.max(1, Math.ceil(sleep.remainingMs / 60_000))}′` : '';

    if ((status === 'stopped' || status === 'finished') && !ended) {
      ended = true;
      // Let this event finish before the screen changes under it.
      setTimeout(() => onEnded(session), 0);
    }
  }

  const onProgress = (event) => render(event.detail);
  session.addEventListener('progress', onProgress);
  // The minutes and the sleep timer move between events.
  const tick = setInterval(() => {
    if (container.isConnected) render();
  }, 15_000);

  pauseBtn.addEventListener('click', () => {
    if (session.status === 'paused') session.resume();
    else session.pause();
  });
  $('replay').addEventListener('click', () => session.replay());
  // Skips the rest of the card (its repeat too) and moves to the next one.
  $('next').addEventListener('click', () => session.jumpToCard(session.currentCardIndex + 1));
  $('end').addEventListener('click', () => session.stop());
  $('to-decks')?.addEventListener('click', onDecks);
  $('deck-name')?.addEventListener('click', onDecks);
  $('tuning').addEventListener('click', onTuning);
  $('timer').addEventListener('click', () => openSleepTimer(session));
  $('transcript')?.addEventListener('click', () => openTranscript(session));

  render();
  return () => {
    clearInterval(tick);
    clearTimeout(preparingTimer);
    session.removeEventListener('progress', onProgress);
  };
}

// The sleep timer: off at the start of every session, with the last length
// one tap away (decided 2026-12-17). No fade: the card playing finishes and it stops
// (the gaps between cards already make the end quiet; fade removed 2026-12-18).
export function openSleepTimer(session) {
  openSheet(
    (body, close) => {
      const prefs = loadPreferences();
      const last = prefs.sleepLastMinutes ?? 30;
      const sleep = session.sleepState();
      const on = Boolean(sleep);
      body.innerHTML = `
        <div class="space-y-4">
          <div class="flex items-start justify-between gap-3">
            <div>
              <h2 class="font-display text-2xl">Sleep timer</h2>
              <p class="text-sm muted">${
                on ? escapeHtml(sleepText(sleep)) + '.' : 'Listening stops once the time is up and the card playing has finished.'
              } Paused time doesn't count.</p>
            </div>
            <button data-role="close" class="icon-btn shrink-0" aria-label="Close">${icon('close', 'w-6 h-6')}</button>
          </div>
          ${
            on
              ? '<button data-role="off" class="btn btn-o w-full">Turn off</button>'
              : `<button data-role="quick" class="btn w-full">${icon('timer', 'w-5 h-5')}Start${SEP}${last} min</button>`
          }
          <div class="flex flex-wrap gap-2" role="group" aria-label="Length">
            ${SLEEP_CHOICES.map((m) => `<button class="chip" data-min="${m}" aria-pressed="false">${m} min</button>`).join('')}
          </div>
        </div>`;
      const start = (m) => {
        savePreferences({ sleepLastMinutes: m });
        session.setSleepTimer(m * 60_000);
        close();
      };
      body.querySelector('[data-role="quick"]')?.addEventListener('click', () => start(last));
      body.querySelector('[data-role="off"]')?.addEventListener('click', () => {
        session.setSleepTimer(null);
        close();
      });
      body.querySelectorAll('[data-min]').forEach((b) => b.addEventListener('click', () => start(Number(b.dataset.min))));
      body.querySelector('[data-role="close"]').addEventListener('click', close);
    },
    { label: 'Sleep timer' }
  );
}
