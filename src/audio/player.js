import { speak } from './tts.js';

export class AudioPlayer {
  constructor(rate = 1) {
    this.audioEl = new Audio();
    this.rate = rate;
    this._resolve = null;
    this._reject = null;
    this.audioEl.addEventListener('ended', () => this._settle('resolve'));
    this.audioEl.addEventListener('error', () => this._settle('reject', new Error('Audio playback failed')));
  }

  _settle(kind, value) {
    const fn = kind === 'resolve' ? this._resolve : this._reject;
    this._resolve = null;
    this._reject = null;
    fn?.(value);
  }

  playUrl(url) {
    return new Promise((resolve, reject) => {
      this._resolve = resolve;
      this._reject = reject;
      this.audioEl.src = url;
      this.audioEl.playbackRate = this.rate;
      this.audioEl.play().catch(reject);
    });
  }

  async playSequence(urls) {
    for (const url of urls) {
      await this.playUrl(url);
    }
  }

  stop() {
    this.audioEl.pause();
    this.audioEl.currentTime = 0;
    this._settle('reject', new DOMException('Aborted', 'AbortError'));
  }

  pause() {
    this.audioEl.pause();
  }

  resume() {
    return this.audioEl.play();
  }
}

export async function playSegment(player, { text, audio, lang, voiceURI, ttsRate, ttsPitch, volume = 1 }) {
  if (audio && audio.length) {
    await player.playSequence(audio);
  } else if (text) {
    await speak(text, lang, voiceURI, ttsRate, ttsPitch, volume);
  }
}
