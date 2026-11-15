// Keeps the banner in step with the user's "Show ads" switch, ad consent and
// where the app runs. Turning the switch off removes the banner at once and
// swaps in the do-nothing provider. Ported from Perillä's core/ads.

// Used in a browser, in development, in tests, and whenever ads are off or not allowed.
export class NoopAdsProvider {
  kind = 'noop';
  bannerHeight = 0;
  async init() {}
  async showBanner() {}
  async hideBanner() {}
  async dispose() {}
  onBannerResize() {
    return () => {};
  }
}

// Real ads only when every one of these holds: a production build, inside
// the Android app, the user's switch on, and the consent flow has said yes.
export function shouldUseRealAds({ mode, isNative, adsEnabled, canRequestAds }) {
  return mode === 'production' && isNative && adsEnabled && canRequestAds;
}

export class AdsController {
  #opts;
  #provider = new NoopAdsProvider();
  #real = null;
  #adsEnabled;
  #canRequestAds = false;
  #bannerWanted = false;
  // Serialises provider switches, so quick toggles can't interleave.
  #queue = Promise.resolve();
  #lastBannerHeight = 0;
  #offResize = () => {};
  #bannerListeners = new Set();

  // opts: { mode, isNative, adsEnabled, createRealProvider }
  constructor(opts) {
    this.#opts = opts;
    this.#adsEnabled = opts.adsEnabled;
  }

  get active() {
    return this.#provider;
  }

  get adsEnabled() {
    return this.#adsEnabled;
  }

  // Height in CSS px of the real banner on screen, 0 when there is none. The
  // page keeps space free only while this is above 0, so ads that are off,
  // not consented to, not loaded, or in a browser leave no empty strip.
  get bannerHeight() {
    return this.#provider.kind !== 'noop' && this.#bannerWanted ? this.#provider.bannerHeight : 0;
  }

  onBannerChange(listener) {
    this.#bannerListeners.add(listener);
    return () => this.#bannerListeners.delete(listener);
  }

  setAdsEnabled(value) {
    this.#adsEnabled = value;
    return this.refresh();
  }

  // Called by the consent flow once Google's consent SDK says whether ads may be requested.
  setCanRequestAds(value) {
    this.#canRequestAds = value;
    return this.refresh();
  }

  showBanner() {
    this.#bannerWanted = true;
    return this.#enqueue(() => this.#provider.showBanner());
  }

  hideBanner() {
    this.#bannerWanted = false;
    return this.#enqueue(() => this.#provider.hideBanner());
  }

  refresh() {
    return this.#enqueue(async () => {
      const useReal = shouldUseRealAds({
        mode: this.#opts.mode,
        isNative: this.#opts.isNative,
        adsEnabled: this.#adsEnabled,
        canRequestAds: this.#canRequestAds,
      });
      if (useReal && this.#provider.kind === 'noop') {
        this.#real ??= this.#opts.createRealProvider();
        await this.#real.init();
        this.#provider = this.#real;
        this.#offResize = this.#real.onBannerResize(() => this.#emitBanner());
        if (this.#bannerWanted) await this.#provider.showBanner();
      } else if (!useReal && this.#provider.kind !== 'noop') {
        const old = this.#provider;
        this.#offResize();
        this.#offResize = () => {};
        this.#provider = new NoopAdsProvider();
        await old.dispose();
      }
    });
  }

  #emitBanner() {
    const height = this.bannerHeight;
    if (height === this.#lastBannerHeight) return;
    this.#lastBannerHeight = height;
    for (const listener of [...this.#bannerListeners]) {
      try {
        listener(height);
      } catch (err) {
        console.error('Language Listen: banner listener failed.', err);
      }
    }
  }

  #enqueue(task) {
    const run = this.#queue.then(task).finally(() => this.#emitBanner());
    // Keep the queue alive after a failure: an ad error must never break the app.
    this.#queue = run.catch((err) => console.warn('Language Listen: ads task failed.', err));
    return this.#queue;
  }
}
