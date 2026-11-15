import { SessionManager } from './manager.js';
import { clearResumeCardIndex } from './progress.js';
import { NativePlayback } from '../native/playback.js';

// The Android app's session: the same interface as SessionManager (the player
// and Browse screens can't tell them apart), but the run loop lives in the
// native SessionService, which keeps playing with the screen off while this
// page is frozen. Queue order, resume position, card sides and the progress
// shape are all inherited; only the playback itself is handed over.
export class NativeSessionManager extends SessionManager {
  constructor(cards, settings, deckHash, { deckId, deckName }) {
    super(cards, settings, null, deckHash);
    this.deckId = deckId;
    this.deckName = deckName;
    this._listener = null;
    // Events sent while the page was frozen may never arrive; ask on return.
    this._onVisible = () => {
      if (!document.hidden) NativePlayback.getState().then((state) => this._apply(state)).catch(() => {});
    };
  }

  async start() {
    if (this.status === 'running') return;
    this.status = 'running';
    this._emitProgress('prompt');
    this._listener = await NativePlayback.addListener('progress', (state) => this._apply(state));
    document.addEventListener('visibilitychange', this._onVisible);
    try {
      await NativePlayback.startSession({
        deckId: this.deckId,
        deckName: this.deckName,
        cards: this.queue.map(({ front, back, frontAudio, backAudio }) => ({ front, back, frontAudio, backAudio })),
        settings: this.settings,
        startIndex: this.index,
        saveProgress: this.settings.order === 'sequential',
      });
    } catch (err) {
      console.warn('Language Listen: the app could not start the session.', err);
      this.status = 'stopped';
      this._emitProgress();
      this._detach();
    }
  }

  _apply({ index, status, phase } = {}) {
    if (!status || status === 'idle' || typeof index !== 'number') return;
    // The browser loop ends with index === queue.length; match it.
    this.index = status === 'finished' ? this.queue.length : index;
    this.status = status;
    if (status === 'finished') clearResumeCardIndex(this.deckHash);
    else this._saveProgress();
    this._emitProgress(phase);
    if (status === 'stopped' || status === 'finished') this._detach();
  }

  _detach() {
    this._listener?.remove();
    this._listener = null;
    document.removeEventListener('visibilitychange', this._onVisible);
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
    this._emitProgress();
    NativePlayback.stop();
    this._detach();
  }

  jumpToCard(index) {
    if (index < 0 || index >= this.queue.length) return;
    this.index = index;
    if (this.status === 'paused') this.status = 'running';
    this._emitProgress('prompt');
    NativePlayback.jump({ index });
  }
}
