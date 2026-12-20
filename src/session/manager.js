import { AudioPlayer, playSegment } from '../audio/player.js';
import { pauseSpeech, resumeSpeech, cancelSpeech } from '../audio/tts.js';
import { createPausableDelay } from './scheduler.js';
import { loadResumeCardIndex, saveResumeCardIndex, clearResumeCardIndex } from './progress.js';
import { newSeed, resumeKey, seededShuffle } from './shuffle.js';

// The sleep timer's fade: over its last FADE_MS the volume falls to FADE_FLOOR,
// and the card that is playing when it runs out finishes at that volume.
export const FADE_MS = 20_000;
export const FADE_FLOOR = 0.25;

// options.stats: counts carried over when a session is restarted with new
// settings mid-listen (Tuning), so "this session" keeps counting.
// options.sleep: {ms, fade} to start with a sleep timer already set.
export class SessionManager extends EventTarget {
  constructor(cards, settings, media, deckHash, { stats = null, sleep = null } = {}) {
    super();
    this.settings = settings;
    if (settings.order === 'random' && !settings.shuffleSeed) settings.shuffleSeed = newSeed();
    this.media = media;
    this.deckHash = deckHash;
    this.resumeKey = resumeKey(deckHash, settings);
    this.player = new AudioPlayer(settings.deckAudioRate ?? 1);
    // The queue *is* the order everything shows/plays in — a shuffled deck's
    // order comes from its saved seed, so the player and the transcript share
    // it, and so does the next session.
    this.queue = this._buildQueue(cards);
    this.index = this._resolveStartIndex();
    this.status = 'idle'; // idle | running | paused | stopped | finished
    // Why it ended: 'end' (End pressed), 'finished' (deck done) or 'sleep' (the sleep timer).
    this.endReason = null;
    this._activeDelay = null;
    this._stopRequested = false;
    this._pendingJumpIndex = null;
    this._prefetched = new Set();
    // Where in the card: 'prompt' (the sentence), 'think', 'answer' (the translation, and the
    // sentence again if repeated) or 'rest'. The answer shows from 'answer' on (ui/reading.js isRevealed).
    this._phase = 'prompt';
    // This session's counts: cards heard to the end, replays, and time spent playing (not paused).
    this.stats = { heard: stats?.heard ?? 0, replayed: stats?.replayed ?? 0, listenedMs: stats?.listenedMs ?? 0 };
    this._runningSince = null;
    // Sleep timer: running time left (paused time doesn't count), whether it has run out.
    this._sleep = null; // {remainingMs, fade, armedAt, fired}
    this._sleepTimeout = null;
    this._fadeInterval = null;
    if (sleep?.ms) this._sleep = { remainingMs: sleep.ms, fade: sleep.fade !== false, armedAt: null, fired: false };
  }

  // Position within `queue` — the single shared order both the main view
  // and Browse display.
  get currentCardIndex() {
    return this.index;
  }

  // The saved place is a queue index, kept per order (see shuffle.js's resumeKey).
  _resolveStartIndex() {
    if (typeof this.settings.startIndex === 'number') {
      const i = this.settings.startIndex;
      delete this.settings.startIndex;
      return i >= 0 && i < this.queue.length ? i : 0;
    }
    if (!this.resumeKey) return 0;
    const saved = loadResumeCardIndex(this.resumeKey);
    if (saved === null) return 0;
    return saved >= 0 && saved < this.queue.length ? saved : 0;
  }

  _buildQueue(cards) {
    return this.settings.order === 'random' ? seededShuffle(cards, this.settings.shuffleSeed) : cards;
  }

  _sides(card) {
    // 'target-only' also plays the target side first; it just never speaks the answer.
    const targetFirst = this.settings.direction !== 'native-to-target';
    const front = {
      text: card.front,
      audioFiles: card.frontAudio,
      lang: this.settings.targetLang,
      voiceURI: this.settings.targetVoiceURI,
      ttsRate: this.settings.targetTtsRate,
      ttsPitch: this.settings.targetPitch,
    };
    const back = {
      text: card.back,
      audioFiles: card.backAudio,
      lang: this.settings.nativeLang,
      voiceURI: this.settings.nativeVoiceURI,
      ttsRate: this.settings.nativeTtsRate,
      ttsPitch: this.settings.nativePitch,
    };
    return targetFirst ? { prompt: front, answer: back } : { prompt: back, answer: front };
  }

  // For UI that needs to show a card's text without playing it (e.g. the
  // Browse list) — respects the same Direction setting as actual playback.
  textForCard(card) {
    const { prompt, answer } = this._sides(card);
    return { promptText: prompt.text, answerText: answer.text };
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
      this.player.audioEl.volume = this._volume();
      await playSegment(this.player, { ...segment, volume: this._volume() });
    } catch (err) {
      console.warn('Language Listen: failed to play a card, skipping.', err);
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
      stats: this.sessionStats(),
      sleep: this.sleepState(),
      endReason: this.endReason,
    };
  }

  // ---- this session's counts ----

  sessionStats() {
    const live = this._runningSince === null ? 0 : performance.now() - this._runningSince;
    return { heard: this.stats.heard, replayed: this.stats.replayed, listenedMs: Math.round(this.stats.listenedMs + live) };
  }

  _setRunning(running) {
    if (running && this._runningSince === null) this._runningSince = performance.now();
    if (!running && this._runningSince !== null) {
      this.stats.listenedMs += performance.now() - this._runningSince;
      this._runningSince = null;
    }
    if (running) this._armSleep();
    else this._disarmSleep();
  }

  // ---- sleep timer: counts playing time only; when it runs out, the card playing finishes and the session ends ----

  // {remainingMs, fade, fired}, or null when there is no timer.
  sleepState() {
    if (!this._sleep) return null;
    const s = this._sleep;
    const live = s.armedAt === null ? 0 : performance.now() - s.armedAt;
    return { remainingMs: Math.max(0, Math.round(s.remainingMs - live)), fade: s.fade, fired: s.fired };
  }

  // ms: null (or 0) turns it off.
  setSleepTimer(ms, { fade = true } = {}) {
    this._disarmSleep();
    this._sleep = ms ? { remainingMs: ms, fade, armedAt: null, fired: false } : null;
    if (this.status === 'running') this._armSleep();
    this._applyVolume();
    this._emitProgress();
  }

  _armSleep() {
    const s = this._sleep;
    if (!s || s.fired || s.armedAt !== null) return;
    s.armedAt = performance.now();
    this._sleepTimeout = setTimeout(() => {
      this._disarmSleep();
      s.remainingMs = 0;
      s.fired = true;
      this._applyVolume();
      this._emitProgress();
    }, s.remainingMs);
    if (s.fade) this._fadeInterval = setInterval(() => this._applyVolume(), 500);
  }

  _disarmSleep() {
    const s = this._sleep;
    clearTimeout(this._sleepTimeout);
    clearInterval(this._fadeInterval);
    this._sleepTimeout = null;
    this._fadeInterval = null;
    if (s && s.armedAt !== null) {
      s.remainingMs = Math.max(0, s.remainingMs - (performance.now() - s.armedAt));
      s.armedAt = null;
    }
  }

  _volume() {
    const sleep = this.sleepState();
    if (!sleep?.fade || sleep.remainingMs >= FADE_MS) return 1;
    return FADE_FLOOR + (1 - FADE_FLOOR) * (sleep.remainingMs / FADE_MS);
  }

  // Deck audio follows the fade as it plays; speech takes its volume when each sentence starts.
  _applyVolume() {
    this.player.audioEl.volume = this._volume();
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
    this._setRunning(true);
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
      if (this._shouldRestartIteration()) continue;
      await this._playSafely({
        text: prompt.text,
        audio: promptAudio,
        lang: prompt.lang,
        voiceURI: prompt.voiceURI,
        ttsRate: prompt.ttsRate,
        ttsPitch: prompt.ttsPitch,
      });
      if (this._shouldRestartIteration()) continue;
      if (this.settings.thinkingMs > 0) this._emitProgress('think');
      await this._waitSafely(this.settings.thinkingMs);
      if (this._shouldRestartIteration()) continue;

      // The translation appears now either way; 'target-only' shows it without speaking it.
      this._emitProgress('answer');
      if (this.settings.direction !== 'target-only') {
        const answerAudio = await this._resolveAudio(answer.audioFiles);
        if (this._shouldRestartIteration()) continue;
        await this._playSafely({
          text: answer.text,
          audio: answerAudio,
          lang: answer.lang,
          voiceURI: answer.voiceURI,
          ttsRate: answer.ttsRate,
          ttsPitch: answer.ttsPitch,
        });
        if (this._shouldRestartIteration()) continue;
      }

      // Reinforcement repeat: hear the target sentence once more after
      // learning what it means. Always the actual target field (card.front),
      // regardless of which side played first per Direction — the point is
      // drilling the language being learned, not just "whatever was second".
      // Phase intentionally stays 'answer' here (not re-emitted as 'prompt'),
      // so the already-revealed translation doesn't disappear from the UI
      // while this replays.
      if (this.settings.repeatTarget) {
        await this._waitSafely(this.settings.repeatDelayMs);
        if (this._shouldRestartIteration()) continue;
        const targetAudio = await this._resolveAudio(card.frontAudio);
        if (this._shouldRestartIteration()) continue;
        await this._playSafely({
          text: card.front,
          audio: targetAudio,
          lang: this.settings.targetLang,
          voiceURI: this.settings.targetVoiceURI,
          ttsRate: this.settings.targetTtsRate,
          ttsPitch: this.settings.targetPitch,
        });
        if (this._shouldRestartIteration()) continue;
      }

      if (this.settings.pauseMs > 0) this._emitProgress('rest');
      await this._waitSafely(this.settings.pauseMs);
      if (this._shouldRestartIteration()) continue;

      this.index += 1;
      this.stats.heard += 1;
      this._saveProgress();
      if (this._sleep?.fired) {
        this._stopRequested = true;
        this.endReason = 'sleep';
      }
    }
    this.status = this._stopRequested ? 'stopped' : 'finished';
    if (this.status === 'finished') {
      this.endReason = 'finished';
      clearResumeCardIndex(this.resumeKey);
    }
    this._setRunning(false);
    this._emitProgress();
  }

  // Hear the card again from its start.
  replay() {
    if (this.status !== 'running' && this.status !== 'paused') return;
    this.stats.replayed += 1;
    this.jumpToCard(this.index);
  }

  // Jump straight to a specific position in `queue` without ending the
  // session. Interrupts whatever's currently playing/waiting; the run loop
  // picks up the new position at its next checkpoint (see
  // _shouldRestartIteration).
  jumpToCard(index) {
    if (index < 0 || index >= this.queue.length) return;
    this._pendingJumpIndex = index;
    this.player.stop();
    cancelSpeech();
    this._activeDelay?.cancel();
    // The run loop's own await settles regardless of pause state (all three
    // interrupts above reject unconditionally), so it'll immediately start
    // playing the new card — reflect that in status rather than leaving it
    // stuck on "paused" while audio is actually playing again.
    if (this.status === 'paused') {
      this.status = 'running';
      this._setRunning(true);
    }
  }

  // Checked after every await in the run loop: true means "abandon the rest
  // of this card's steps and go back to the top of the while loop" — for a
  // stop, that loop-top check ends things; for a jump, this.index has
  // already been updated so the loop simply continues from the new spot.
  _shouldRestartIteration() {
    if (this._stopRequested) return true;
    if (this._pendingJumpIndex !== null) {
      this.index = this._pendingJumpIndex;
      this._pendingJumpIndex = null;
      this._saveProgress();
      return true;
    }
    return false;
  }

  _saveProgress() {
    if (!this.resumeKey) return;
    saveResumeCardIndex(this.resumeKey, this.currentCardIndex);
  }

  _wait(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    const pausable = createPausableDelay(ms);
    this._activeDelay = pausable;
    return pausable.promise.finally(() => {
      this._activeDelay = null;
    });
  }

  // stop()/jumpToCard() cancel an in-flight wait by rejecting it; the
  // rejection itself doesn't need to propagate anywhere — the checkpoint
  // right after this call (_shouldRestartIteration) is what actually decides
  // what happens next.
  async _waitSafely(ms) {
    try {
      await this._wait(ms);
    } catch {
      // interrupted — handled by the caller's _shouldRestartIteration() check
    }
  }

  // Tuning's changes to the session playing, without starting it again: the
  // card playing carries on as it was going, and the next line spoken uses
  // them (timings, voices, speed, pitch, direction, the repeat, shown lines'
  // place). Order, its shuffle and a start card change which card comes when,
  // so those take a new session instead and are left alone here.
  updateSettings(next) {
    const { order, shuffleSeed, startIndex, ...rest } = next;
    Object.assign(this.settings, rest);
    this.player.rate = this.settings.deckAudioRate ?? 1;
    this._emitProgress();
  }

  pause() {
    if (this.status !== 'running') return;
    this.status = 'paused';
    this._setRunning(false);
    this.player.pause();
    pauseSpeech();
    this._activeDelay?.pause();
    this._emitProgress();
  }

  resume() {
    if (this.status !== 'paused') return;
    this.status = 'running';
    this._setRunning(true);
    this.player.resume().catch(() => {});
    resumeSpeech();
    this._activeDelay?.resume();
    this._emitProgress();
  }

  // Let go of this session because another replaces it (Tuning restarts the
  // deck with new settings; another deck starts). In the page that stops it.
  detach() {
    this.stop();
  }

  stop() {
    this._stopRequested = true;
    this.endReason ??= 'end';
    this.status = 'stopped';
    this._setRunning(false);
    this.player.stop();
    cancelSpeech();
    this._activeDelay?.cancel();
    this._emitProgress();
  }
}
