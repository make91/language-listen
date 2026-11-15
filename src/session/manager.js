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
    this.player = new AudioPlayer(settings.deckAudioRate ?? 1);
    // The queue *is* the order everything shows/plays in — for Random order
    // it's shuffled once here, at session start, and both the main view and
    // Browse then share that same fixed order for the rest of the session
    // (rather than Browse showing the deck's original order while playback
    // jumps around it unpredictably).
    this.queue = this._buildQueue(cards);
    this.index = this._resolveStartIndex();
    this.status = 'idle'; // idle | running | paused | stopped | finished
    this._activeDelay = null;
    this._stopRequested = false;
    this._pendingJumpIndex = null;
    this._prefetched = new Set();
    this._phase = 'prompt'; // 'prompt' | 'answer' — which side is currently showing/playing
  }

  // Position within `queue` — the single shared order both the main view
  // and Browse display.
  get currentCardIndex() {
    return this.index;
  }

  // Resume position is only meaningful for Sequential order (Random
  // reshuffles fresh every session, so a saved position wouldn't line up
  // with the new shuffle) and is stored as a plain queue index, which for
  // Sequential order is the same thing as a position in the deck itself.
  _resolveStartIndex() {
    if (this.settings.order !== 'sequential' || !this.deckHash) return 0;
    const saved = loadResumeCardIndex(this.deckHash);
    if (saved === null) return 0;
    return saved >= 0 && saved < this.queue.length ? saved : 0;
  }

  _buildQueue(cards) {
    return this.settings.order === 'random' ? shuffle(cards) : cards;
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
      await playSegment(this.player, segment);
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

      await this._waitSafely(this.settings.pauseMs);
      if (this._shouldRestartIteration()) continue;

      this.index += 1;
      this._saveProgress();
    }
    this.status = this._stopRequested ? 'stopped' : 'finished';
    if (this.status === 'finished') clearResumeCardIndex(this.deckHash);
    this._emitProgress();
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
    if (this.status === 'paused') this.status = 'running';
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
    if (this.settings.order !== 'sequential' || !this.deckHash) return;
    saveResumeCardIndex(this.deckHash, this.currentCardIndex);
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
