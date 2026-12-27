import { SessionManager } from './manager.js';
import { clearResumeCardIndex, saveResumeCardIndex } from './progress.js';
import { NativePlayback } from '../native/playback.js';

// The Android app's session: the same interface as SessionManager (Listen and
// the transcript can't tell them apart), but the run loop lives in the native
// SessionService, which keeps playing with the screen off while this page is
// frozen. Queue order, resume position, card sides and the progress shape are
// all inherited; only the playback itself is handed over, and the counts and
// the sleep timer are the service's (it keeps them while the page is frozen).
export class NativeSessionManager extends SessionManager {
  // options.tile: the language tile's text for the lock screen's artwork (e.g. "日").
  // options.attach: the service is already playing this deck (the app was
  // closed and opened again): listen to it instead of starting it.
  constructor(cards, settings, deckHash, { deckId, deckName, tile = '', stats = null, sleep = null, attach = null }) {
    super(cards, settings, null, deckHash, { stats, sleep });
    this.deckId = deckId;
    this.deckName = deckName;
    this.tile = tile;
    this._listener = null;
    this._native = null; // the last state from the service, and when it came: {state, at}
    // Events sent while the page was frozen may never arrive; ask on return.
    this._onVisible = () => {
      if (!document.hidden) NativePlayback.getState().then((state) => this._apply(state)).catch(() => {});
    };
    if (attach) {
      this._attachTo(attach);
    }
  }

  async _listen() {
    this._listener = await NativePlayback.addListener('progress', (state) => this._apply(state));
    document.addEventListener('visibilitychange', this._onVisible);
  }

  _attachTo(state) {
    this.status = state.status;
    this._listen().then(() => NativePlayback.getState().then((s) => this._apply(s)).catch(() => {}));
    this._apply(state);
  }

  async start() {
    if (this.status === 'running') return;
    this.status = 'running';
    this._emitProgress('prompt');
    await this._listen();
    const sleep = this._sleep;
    try {
      await NativePlayback.startSession({
        deckId: this.deckId,
        deckName: this.deckName,
        tile: this.tile,
        cards: this.queue.map(({ front, back, frontAudio, backAudio }) => ({ front, back, frontAudio, backAudio })),
        settings: this.settings,
        startIndex: this.index,
        saveProgress: Boolean(this.resumeKey),
        resumeKey: this.resumeKey ?? '',
        stats: this.stats,
        sleepMs: sleep ? Math.round(sleep.remainingMs) : 0,
      });
    } catch (err) {
      console.warn('Language Listen: the app could not start the session.', err);
      this.status = 'stopped';
      this._emitProgress();
      this._detach();
    }
  }

  updateSettings(next) {
    super.updateSettings(next);
    NativePlayback.updateSettings({ settings: this.settings }).catch((err) =>
      console.warn('Language Listen: the app could not take the new settings.', err)
    );
  }

  _apply(state = {}) {
    const { index, status, phase } = state;
    if (!status || status === 'idle' || typeof index !== 'number') return;
    // A state from another session (the service plays one deck at a time).
    if (state.deckId && state.deckId !== this.deckId) return;
    this._native = { state, at: performance.now() };
    // The browser loop ends with index === queue.length; match it.
    this.index = status === 'finished' ? this.queue.length : index;
    this.status = status;
    if (state.endReason) this.endReason = state.endReason;
    if (status === 'finished') clearResumeCardIndex(this.resumeKey);
    else if (this.resumeKey) saveResumeCardIndex(this.resumeKey, this.index);
    this._emitProgress(phase);
    if (status === 'stopped' || status === 'finished') this._detach();
  }

  // The next startSession replaces what the service plays; stopping it first
  // would only flash the notification away and back.
  detach() {
    this._detach();
  }

  _detach() {
    this._listener?.remove();
    this._listener = null;
    document.removeEventListener('visibilitychange', this._onVisible);
  }

  // Until the service's first state arrives, a session just started has nothing to hear yet either.
  preparing() {
    if (this.status !== 'running') return false;
    return this._native ? Boolean(this._native.state.preparing) : true;
  }

  // The service counts; between its events the time is extrapolated while playing.
  sessionStats() {
    const n = this._native?.state;
    if (!n) return super.sessionStats();
    const live = n.status === 'running' ? performance.now() - this._native.at : 0;
    return { heard: n.heard ?? 0, replayed: n.replayed ?? 0, listenedMs: Math.round((n.listenedMs ?? 0) + live) };
  }

  sleepState() {
    const n = this._native?.state;
    if (!n) return super.sleepState();
    if (typeof n.sleepRemainingMs !== 'number' || n.sleepRemainingMs < 0) return null;
    const live = n.status === 'running' && !n.sleepFired ? performance.now() - this._native.at : 0;
    return { remainingMs: Math.max(0, Math.round(n.sleepRemainingMs - live)), fired: Boolean(n.sleepFired) };
  }

  // Why the service paused, when it wasn't the pause button: 'headphones' or 'call'.
  pauseReason() {
    return this._native?.state?.pauseReason ?? null;
  }

  // The commands update the screen at once; the service's next event confirms.
  pause() {
    if (this.status !== 'running') return;
    this.status = 'paused';
    this._emitProgress();
    NativePlayback.pause();
  }

  resume() {
    if (this.status !== 'paused') return;
    this.status = 'running';
    this._emitProgress();
    NativePlayback.resume();
  }

  stop() {
    this.status = 'stopped';
    this.endReason ??= 'end';
    this._emitProgress();
    NativePlayback.stop();
    this._detach();
  }

  replay() {
    if (this.status !== 'running' && this.status !== 'paused') return;
    if (this.status === 'paused') this.status = 'running';
    this._emitProgress('prompt');
    NativePlayback.replay();
  }

  setSleepTimer(ms) {
    // Shown at once; the service's event replaces it.
    this._native = this._native && {
      state: { ...this._native.state, sleepRemainingMs: ms || -1, sleepFired: false },
      at: performance.now(),
    };
    if (!this._native) this._sleep = ms ? { remainingMs: ms, armedAt: null, fired: false } : null;
    NativePlayback.setSleepTimer({ ms: ms || 0 });
    this._emitProgress();
  }

  jumpToCard(index) {
    if (index < 0 || index >= this.queue.length) return;
    this.index = index;
    if (this.status === 'paused') this.status = 'running';
    this._emitProgress('prompt');
    NativePlayback.jump({ index });
  }
}
