import { AudioPlayer, playSegment } from '../audio/player.js';
import { pauseSpeech, resumeSpeech, cancelSpeech } from '../audio/tts.js';
import { getSilentAudioUrl } from '../audio/silence.js';
import { setMediaSessionHandlers, updateMediaSessionMetadata, setMediaSessionPlaybackState } from '../audio/mediaSession.js';

function shuffle(array) {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export class SessionManager extends EventTarget {
  constructor(cards, settings, media, deckName) {
    super();
    this.settings = settings;
    this.media = media;
    this.deckName = deckName;
    this.player = new AudioPlayer();
    this.queue = this._buildQueue(cards);
    this.index = 0;
    this.status = 'idle'; // idle | running | paused | stopped | finished
    this._stopRequested = false;
    this._prefetched = new Set();

    // A second, permanently-looping silent track, independent of the main
    // playback element. The main element goes idle while TTS is speaking
    // (speechSynthesis isn't tied to it), and that idle window is exactly
    // when background TTS has been observed to fail — this keeps *something*
    // audibly active for the entire session, TTS included, not just the
    // gaps between clips.
    this._keepAliveAudio = new Audio();
    this._keepAliveAudio.loop = true;
    this._keepAliveStarted = false;

    setMediaSessionHandlers({
      onPlay: () => this.resume(),
      onPause: () => this.pause(),
      onStop: () => this.stop(),
    });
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

  _emitProgress() {
    const index = Math.min(this.index, this.queue.length);
    const card = this.queue[this.index] ?? null;

    this._updateMediaSession(index, card);

    this.dispatchEvent(
      new CustomEvent('progress', {
        detail: { index, total: this.queue.length, status: this.status, card },
      })
    );
  }

  // Keeps the OS-level "now playing" info (lock screen, headset controls)
  // in sync — see audio/mediaSession.js for why this matters on mobile.
  _updateMediaSession(index, card) {
    if (card) {
      updateMediaSessionMetadata({
        title: card.front || card.back || 'Anki Stream',
        artist: `Card ${index + 1} of ${this.queue.length}`,
        album: this.deckName || 'Anki Stream',
      });
    }
    const playbackState = { running: 'playing', paused: 'paused' }[this.status] ?? 'none';
    setMediaSessionPlaybackState(playbackState);
  }

  async start() {
    if (this.status === 'running') return;
    this.status = 'running';
    this._stopRequested = false;
    this._startKeepAlive();
    this._emitProgress();
    try {
      await this._runLoop();
    } catch (err) {
      if (err?.name !== 'AbortError') throw err;
    }
  }

  // Started once per session, from the same user-gesture click that starts
  // everything else, and left running until stop() — independent of
  // individual-card pause/resume, since its only job is keeping the page
  // "actively playing something" for the whole time the session is open.
  _startKeepAlive() {
    if (this._keepAliveStarted) return;
    this._keepAliveStarted = true;
    this._keepAliveAudio.src = getSilentAudioUrl(5000);
    this._keepAliveAudio.play().catch(() => {});
  }

  _stopKeepAlive() {
    this._keepAliveAudio.pause();
    this._keepAliveStarted = false;
  }

  async _runLoop() {
    while (this.index < this.queue.length) {
      if (this._stopRequested) break;
      const card = this.queue[this.index];
      const { prompt, answer } = this._sides(card);
      this._emitProgress();
      this._prefetchNext();

      const promptAudio = await this._resolveAudio(prompt.audioFiles);
      if (this._stopRequested) break;
      await this._playSafely({ text: prompt.text, audio: promptAudio, lang: prompt.lang });
      if (this._stopRequested) break;
      await this._wait(this.settings.thinkingMs);
      if (this._stopRequested) break;

      const answerAudio = await this._resolveAudio(answer.audioFiles);
      if (this._stopRequested) break;
      await this._playSafely({ text: answer.text, audio: answerAudio, lang: answer.lang });
      if (this._stopRequested) break;
      await this._wait(this.settings.pauseMs);
      if (this._stopRequested) break;

      this.index += 1;
    }
    this.status = this._stopRequested ? 'stopped' : 'finished';
    this._emitProgress();
  }

  // "Waiting" is real (silent) audio played through the same persistent
  // element as everything else — not a setTimeout — so the browser sees
  // continuous playback for the whole session, not just the parts with
  // actual recorded/spoken audio, and pause/resume/stop all reuse the exact
  // same audio-element logic already in place for real clips.
  async _wait(ms) {
    if (!ms || ms <= 0) return;
    await this._playSafely({ text: '', audio: [getSilentAudioUrl(ms)] });
  }

  pause() {
    if (this.status !== 'running') return;
    this.status = 'paused';
    this.player.pause();
    pauseSpeech();
    this._emitProgress();
  }

  resume() {
    if (this.status !== 'paused') return;
    this.status = 'running';
    this.player.resume().catch(() => {});
    resumeSpeech();
    this._emitProgress();
  }

  stop() {
    this._stopRequested = true;
    this.status = 'stopped';
    this.player.stop();
    cancelSpeech();
    this._stopKeepAlive();
    this._emitProgress();
  }
}
