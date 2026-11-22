// "Show ads" on the Settings screen (appSettings.js), and "Privacy choices" when Google's consent
// SDK says the user must be able to reopen it (EEA/UK). Android app only.
import { adsAvailable, ads, consent, setAdsEnabled } from '../ads/index.js';

export function adSettingsHtml() {
  if (!adsAvailable) return '';
  return `
    <div class="space-y-2 rounded-lg bg-slate-900 border border-slate-800 px-4 py-3">
      <label class="flex items-center gap-2 text-sm text-slate-300">
        <input data-role="ads-enabled" type="checkbox" ${ads.adsEnabled ? 'checked' : ''} class="rounded border-slate-700 bg-slate-900" />
        Show ads
      </label>
      <p class="text-xs text-slate-500">A small banner at the bottom of the home screen only, never while you listen. Ads help keep this app free and maintained. You can turn them off anytime, for free.</p>
      <button data-role="privacy-choices" class="hidden text-sm text-slate-400 underline hover:text-slate-200">Privacy choices</button>
    </div>
  `;
}

export function bindAdSettings(container) {
  if (!adsAvailable) return;
  const adsSwitch = container.querySelector('[data-role="ads-enabled"]');
  adsSwitch.addEventListener('change', () => setAdsEnabled(adsSwitch.checked));

  const privacyBtn = container.querySelector('[data-role="privacy-choices"]');
  privacyBtn.addEventListener('click', () => consent.openPrivacyOptions());
  const syncPrivacy = (state) => privacyBtn.classList.toggle('hidden', !state.privacyOptionsRequired);
  syncPrivacy(consent.state);
  // Stops once this view has been replaced by another screen.
  const unsubscribe = consent.subscribe((state) => {
    if (!container.isConnected) {
      unsubscribe();
      return;
    }
    syncPrivacy(state);
  });
}
