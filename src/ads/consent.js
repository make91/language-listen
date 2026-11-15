// Ad consent (EU/UK and US-state privacy rules) through Google's User
// Messaging Platform (UMP), which the AdMob plugin wraps. No ad loads before
// it has answered: the controller starts with canRequestAds false and only
// this flips it. The "Show ads" switch is separate: with ads off nothing is
// asked, though "Privacy choices" stays reachable when UMP requires it.

const STATUSES = ['NOT_REQUIRED', 'OBTAINED', 'REQUIRED', 'UNKNOWN'];

function toConsentInfo(raw) {
  return {
    status: STATUSES.includes(raw?.status) ? raw.status : 'UNKNOWN',
    canRequestAds: raw?.canRequestAds === true,
    formAvailable: raw?.isConsentFormAvailable === true,
    privacyOptionsRequired: raw?.privacyOptionsRequirementStatus === 'REQUIRED',
  };
}

export class AdMobConsentPlatform {
  #plugin;

  constructor(plugin) {
    this.#plugin = plugin;
  }

  async requestInfo() {
    // The app is not aimed at children.
    return toConsentInfo(await this.#plugin.requestConsentInfo({ tagForUnderAgeOfConsent: false }));
  }

  async showConsentForm() {
    return toConsentInfo(await this.#plugin.showConsentForm());
  }

  showPrivacyOptionsForm() {
    return this.#plugin.showPrivacyOptionsForm();
  }
}

// In a browser and in development: nothing to ask, and no ads may be requested.
export class NoopConsentPlatform {
  async requestInfo() {
    return { status: 'NOT_REQUIRED', canRequestAds: false, formAvailable: false, privacyOptionsRequired: false };
  }
  async showConsentForm() {
    return this.requestInfo();
  }
  async showPrivacyOptionsForm() {}
}

export class ConsentManager {
  #platform;
  #onCanRequestAds;
  #state = { phase: 'idle', canRequestAds: false, privacyOptionsRequired: false, status: 'UNKNOWN' };
  #inFlight = null;
  #listeners = new Set();

  constructor({ platform, onCanRequestAds }) {
    this.#platform = platform;
    this.#onCanRequestAds = onCanRequestAds;
  }

  get state() {
    return { ...this.#state };
  }

  // Asks UMP for the consent status and shows its form when one is required.
  // Concurrent calls share one run. Never throws.
  gather() {
    this.#inFlight ??= this.#run(async () => {
      const info = await this.#platform.requestInfo();
      return info.status === 'REQUIRED' && info.formAvailable ? this.#platform.showConsentForm() : info;
    }).finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  // "Privacy choices": reopens UMP's options form, then reads consent again.
  async openPrivacyOptions() {
    if (this.#inFlight) await this.#inFlight;
    return this.#run(async () => {
      await this.#platform.showPrivacyOptionsForm();
      return this.#platform.requestInfo();
    });
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async #run(step) {
    this.#set({ ...this.#state, phase: 'gathering' });
    let next;
    try {
      const info = await step();
      next = {
        phase: 'resolved',
        canRequestAds: info.canRequestAds === true,
        privacyOptionsRequired: info.privacyOptionsRequired === true,
        status: info.status,
      };
    } catch (err) {
      console.warn('Language Listen: consent flow failed.', err);
      // Keep what was known before; never guess "may request ads".
      next = { ...this.#state, phase: 'error' };
    }
    this.#set(next);
    try {
      await this.#onCanRequestAds?.(next.canRequestAds);
    } catch (err) {
      console.warn('Language Listen: consent callback failed.', err);
    }
    return { ...next };
  }

  #set(state) {
    this.#state = state;
    for (const listener of [...this.#listeners]) {
      try {
        listener({ ...state });
      } catch (err) {
        console.error('Language Listen: consent listener failed.', err);
      }
    }
  }
}
