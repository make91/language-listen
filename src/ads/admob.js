// The banner through @capacitor-community/admob. The plugin object is passed
// in, so the tests can hand over a fake one.

export const BANNER_SIZE_CHANGED = 'bannerAdSizeChanged';
export const BANNER_FAILED_TO_LOAD = 'bannerAdFailedToLoad';

// Space kept free from the moment a banner is asked for until the plugin
// reports its real size. An anchored adaptive banner on a phone is 50 to
// ~60 dp tall; reserving a little too much for a moment beats a banner
// appearing on top of the buttons (accidental taps break AdMob's policy).
export const ESTIMATED_BANNER_HEIGHT = 60;
const MAX_BANNER_HEIGHT = 200;

export class AdMobProvider {
  kind = 'admob';
  #plugin;
  #config;
  #initialized = null;
  #state = 'none'; // 'none' | 'shown' | 'hidden'
  #height = 0;
  #resizeListeners = new Set();
  #listenerHandles = [];

  constructor(plugin, config) {
    this.#plugin = plugin;
    this.#config = config;
  }

  get bannerHeight() {
    return this.#height;
  }

  onBannerResize(listener) {
    this.#resizeListeners.add(listener);
    return () => this.#resizeListeners.delete(listener);
  }

  init() {
    this.#listenToBanner();
    this.#initialized ??= this.#plugin.initialize({ initializeForTesting: this.#config.isTesting }).catch((err) => {
      this.#initialized = null;
      throw err;
    });
    return this.#initialized;
  }

  async showBanner() {
    await this.init();
    if (this.#state === 'shown') return;
    if (this.#state === 'hidden') {
      await this.#plugin.resumeBanner();
    } else {
      await this.#plugin.showBanner({
        adId: this.#config.bannerId,
        isTesting: this.#config.isTesting,
        adSize: 'ADAPTIVE_BANNER',
        position: 'BOTTOM_CENTER',
        margin: 0,
      });
    }
    this.#state = 'shown';
    if (this.#height === 0) this.#setHeight(ESTIMATED_BANNER_HEIGHT);
  }

  async hideBanner() {
    if (this.#state !== 'shown') return;
    this.#state = 'hidden';
    this.#setHeight(0);
    try {
      await this.#plugin.hideBanner();
    } catch (err) {
      this.#state = 'none'; // e.g. the banner had already failed and been destroyed
      throw err;
    }
  }

  async dispose() {
    const handles = this.#listenerHandles;
    this.#listenerHandles = [];
    await Promise.all(handles.map((h) => h.then((x) => x.remove()).catch(() => {})));
    if (this.#state === 'none') return;
    this.#state = 'none';
    this.#setHeight(0);
    await this.#plugin.removeBanner();
  }

  #listenToBanner() {
    if (this.#listenerHandles.length) return;
    const safe = (p) => {
      p.catch((err) => console.warn('Language Listen: banner listener failed.', err));
      return p;
    };
    this.#listenerHandles = [
      safe(
        this.#plugin.addListener(BANNER_SIZE_CHANGED, (info) => {
          // Stale events (such as the 0 sent after hiding) count only while a banner is up.
          if (this.#state !== 'shown') return;
          const h = Number(info?.height);
          if (Number.isFinite(h)) this.#setHeight(Math.min(Math.max(0, h), MAX_BANNER_HEIGHT));
        })
      ),
      // The plugin destroys a banner that failed to load (no fill, offline),
      // so the next showBanner() has to create a new one, not resume it.
      safe(
        this.#plugin.addListener(BANNER_FAILED_TO_LOAD, () => {
          this.#state = 'none';
          this.#setHeight(0);
        })
      ),
    ];
  }

  #setHeight(height) {
    const h = Math.round(height);
    if (h === this.#height) return;
    this.#height = h;
    for (const listener of [...this.#resizeListeners]) {
      try {
        listener(h);
      } catch (err) {
        console.error('Language Listen: banner resize listener failed.', err);
      }
    }
  }
}
