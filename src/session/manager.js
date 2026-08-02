import { AudioPlayer, playSegment } from '../audio/player.js';
import { pauseSpeech, resumeSpeech, cancelSpeech } from '../audio/tts.js';
import { createPausableDelay } from './scheduler.js';
import { loadResumeCardIndex, saveResumeCardIndex, clearResumeCardIndex } from './progress.js';

function shuffle(array) {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export class SessionManager extends EventTarget {
  constructor(cards, settings, media, deckHash) {
    super();
    this.settings = settings;
    this.media = media;
    this.deckHash = deckHash;
    this.player = new AudioPlayer();
    this.queue = this._buildQueue(cards);
    this.index = this._resolveStartIndex();
    this.status = 'idle'; // idle | running | paused | stopped | finished
    this._activeDelay = null;
    this._stopRequested = false;
    this._prefetched = new Set();
    this._phase = 'prompt'; // 'prompt' | 'answer' — which side is currently showing/playing
  }

  // Resume position is only meaningful for Sequential order (Random reshuffles
  // every session) and is stored as a card index, not a raw queue index, so
  // it stays correct even if Repetitions changes between sessions.
  _resolveStartIndex() {
    if (this.settings.order !== 'sequential' || !this.deckHash) return 0;
    const savedCardIndex = loadResumeCardIndex(this.deckHash);
    if (savedCardIndex === null) return 0;
    const startIndex = savedCardIndex * this.settings.repetitions;
    return startIndex >= 0 && startIndex < this.queue.length ? startIndex : 0;
  }

  _buildQueue(cards) {
    const ordered = this.settings.order === 'random' ? shuffle(cards) : cards;
    const queue = [];
    for (const card of ordered) {
      for (let i = 0; i < this.settings.repetitions; i++) queue.push(card);
    }
    return queue;
  }

  _sides(card) {
    const targetFirst = this.settings.direction === 'target-to-native';
    const front = { text: card.front, audioFiles: card.frontAudio, lang: this.settings.targetLang };
    const back = { text: card.back, audioFiles: card.backAudio, lang: this.settings.nativeLang };
    return targetFirst ? { prompt: front, answer: back } : { prompt: back, answer: front };
  }

  // Deck audio is decompressed on demand (see anki/parser.js's media
  // resolver), not all upfront, so large decks don't stall on import.
  async _resolveAudio(audioFiles) {
    if (this.settings.forceTts || !this.media || !audioFiles?.length) return [];
    const urls = await Promise.all(audioFiles.map((file) => this.media.resolve(file)));
    return urls.filter(Boolean);
  }

  // A single corrupted/unsupported audio file shouldn't be able to kill an
  // entire session — log it and move on rather than letting the error
  // propagate out of the run loop.
  async _playSafely(segment) {
    try {
      await playSegment(this.player, segment);
    } catch (err) {
      console.warn('Anki Stream: failed to play a card, skipping.', err);
    }
  }

  // Start decompressing the next card's audio while the current one is
  // still playing/waiting, so it's usually already cached by the time we
  // get there instead of stalling mid-session.
  _prefetchNext() {
    if (this.settings.forceTts || !this.media) return;
    const next = this.queue[this.index + 1];
    if (!next || this._prefetched.has(next)) return;
    this._prefetched.add(next);
    for (const file of [...next.frontAudio, ...next.backAudio]) {
      this.media.resolve(file).catch(() => {});
    }
  }

  // Builds the same detail shape used for both the 'progress' event and the
  // initial render the UI does before any event has fired.
  currentProgress() {
    const index = Math.min(this.index, this.queue.length);
    const card = this.queue[this.index] ?? null;
    const sides = card ? this._sides(card) : null;
    return {
      index,
      total: this.queue.length,
      status: this.status,
      card,
      phase: this._phase,
      promptText: sides?.prompt.text ?? '',
      answerText: sides?.answer.text ?? '',
    };
  }

  // phase, when given, marks a transition (e.g. prompt -> answer becoming
  // visible after the thinking pause); omitted for status-only updates
  // (pause/resume/stop), which should keep whichever phase was already showing.
  _emitProgress(phase) {
    if (phase) this._phase = phase;
    this.dispatchEvent(new CustomEvent('progress', { detail: this.currentProgress() }));
  }

  async start() {
    if (this.status === 'running') return;
    this.status = 'running';
    this._stopRequested = false;
    this._emitProgress();
    try {
      await this._runLoop();
    } catch (err) {
      if (err?.name !== 'AbortError') throw err;
    }
  }

  async _runLoop() {
    while (this.index < this.queue.length) {
      if (this._stopRequested) break;
      const card = this.queue[this.index];
      const { prompt, answer } = this._sides(card);
      this._emitProgress('prompt');
      this._prefetchNext();

      const promptAudio = await this._resolveAudio(prompt.audioFiles);
      if (this._stopRequested) break;
      await this._playSafely({ text: prompt.text, audio: promptAudio, lang: prompt.lang });
      if (this._stopRequested) break;
      await this._wait(this.settings.thinkingMs);
      if (this._stopRequested) break;

      this._emitProgress('answer');
      const answerAudio = await this._resolveAudio(answer.audioFiles);
      if (this._stopRequested) break;
      await this._playSafely({ text: answer.text, audio: answerAudio, lang: answer.lang });
      if (this._stopRequested) break;
      await this._wait(this.settings.pauseMs);
      if (this._stopRequested) break;

      this.index += 1;
      this._saveProgress();
    }
    this.status = this._stopRequested ? 'stopped' : 'finished';
    if (this.status === 'finished') clearResumeCardIndex(this.deckHash);
    this._emitProgress();
  }

  _saveProgress() {
    if (this.settings.order !== 'sequential' || !this.deckHash) return;
    saveResumeCardIndex(this.deckHash, Math.floor(this.index / this.settings.repetitions));
  }

  _wait(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    const pausable = createPausableDelay(ms);
    this._activeDelay = pausable;
    return pausable.promise.finally(() => {
      this._activeDelay = null;
    });
  }

  pause() {
    if (this.status !== 'running') return;
    this.status = 'paused';
    this.player.pause();
    pauseSpeech();
    this._activeDelay?.pause();
    this._emitProgress();
  }

  resume() {
    if (this.status !== 'paused') return;
    this.status = 'running';
    this.player.resume().catch(() => {});
    resumeSpeech();
    this._activeDelay?.resume();
    this._emitProgress();
  }

  stop() {
    this._stopRequested = true;
    this.status = 'stopped';
    this.player.stop();
    cancelSpeech();
    this._activeDelay?.cancel();
    this._emitProgress();
  }
}
