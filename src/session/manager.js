import { AudioPlayer, playSegment } from '../audio/player.js';
import { pauseSpeech, resumeSpeech, cancelSpeech } from '../audio/tts.js';
import { createPausableDelay } from './scheduler.js';

function shuffle(array) {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export class SessionManager extends EventTarget {
  constructor(cards, settings) {
    super();
    this.settings = settings;
    this.player = new AudioPlayer();
    this.queue = this._buildQueue(cards);
    this.index = 0;
    this.status = 'idle'; // idle | running | paused | stopped | finished
    this._activeDelay = null;
    this._stopRequested = false;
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
    const front = { text: card.front, audio: card.frontAudio, lang: this.settings.targetLang };
    const back = { text: card.back, audio: card.backAudio, lang: this.settings.nativeLang };
    return targetFirst ? { prompt: front, answer: back } : { prompt: back, answer: front };
  }

  _emitProgress() {
    this.dispatchEvent(
      new CustomEvent('progress', {
        detail: {
          index: Math.min(this.index, this.queue.length),
          total: this.queue.length,
          status: this.status,
          card: this.queue[this.index] ?? null,
        },
      })
    );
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
      this._emitProgress();

      await playSegment(this.player, prompt);
      if (this._stopRequested) break;
      await this._wait(this.settings.thinkingMs);
      if (this._stopRequested) break;

      await playSegment(this.player, answer);
      if (this._stopRequested) break;
      await this._wait(this.settings.pauseMs);
      if (this._stopRequested) break;

      this.index += 1;
    }
    this.status = this._stopRequested ? 'stopped' : 'finished';
    this._emitProgress();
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
