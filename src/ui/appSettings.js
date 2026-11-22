// The app's own settings, opened from the top of the home screen: for now only
// "Show ads" and "Privacy choices". They live here rather than on the home
// screen because its last item sat right above the bottom banner, and AdMob
// counts a control next to a banner as an invitation to accidental clicks
// (https://support.google.com/admob/answer/6275345). Here they are the first
// thing on a short screen, far from the banner.
import { adSettingsHtml, bindAdSettings } from './adSettings.js';

export function renderAppSettings(container, { onBack }) {
  container.innerHTML = `
    <div class="space-y-6">
      <button data-role="back" class="text-sm text-slate-400 hover:text-slate-200">&larr; Back</button>
      <h2 class="text-xl font-semibold">Settings</h2>
      ${adSettingsHtml()}
    </div>
  `;
  container.querySelector('[data-role="back"]').addEventListener('click', onBack);
  bindAdSettings(container);
}
