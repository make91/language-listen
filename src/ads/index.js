// The one place that touches the AdMob plugin: a bottom banner in the Android
// app, which the user can turn off for free in "Show ads" in Settings.
// A browser never shows ads; nor does `npm run dev`. An APK built with the
// test IDs (scripts/build-apk) shows Google's labelled test ads.
import { Capacitor } from '@capacitor/core';
import { AdMob } from '@capacitor-community/admob';
import { loadPreferences, savePreferences } from '../ui/preferences.js';
import { AdMobProvider } from './admob.js';
import { resolveAdsConfig } from './config.js';
import { AdMobConsentPlatform, ConsentManager, NoopConsentPlatform } from './consent.js';
import { AdsController } from './controller.js';
import { placeBanner } from './placement.js';

const isNative = Capacitor.isNativePlatform();
const mode = import.meta.env.MODE;
// Whether this build can show ads at all; the home screen hides Settings otherwise.
export const adsAvailable = isNative && mode === 'production';

export const ads = new AdsController({
  mode,
  isNative,
  adsEnabled: loadPreferences().adsEnabled ?? true,
  createRealProvider: () => new AdMobProvider(AdMob, resolveAdsConfig(import.meta.env)),
});

export const consent = new ConsentManager({
  platform: adsAvailable ? new AdMobConsentPlatform(AdMob) : new NoopConsentPlatform(),
  onCanRequestAds: (value) => ads.setCanRequestAds(value),
});

// Consent is asked only once the user has ads on: at start-up, or the first
// time they turn the switch back on.
let consentAsked = false;
function askConsentIfAdsOn() {
  if (consentAsked || !ads.adsEnabled || !adsAvailable) return;
  consentAsked = true;
  consent.gather();
}

export function setAdsEnabled(value) {
  savePreferences({ adsEnabled: value });
  ads.setAdsEnabled(value);
  askConsentIfAdsOn();
}

// The native banner floats over the bottom of the WebView, so while it is up
// the page ends in that much empty space plus BANNER_GAP. Without the gap, a
// screen scrolled to its end put its last button ("Start session", the one
// tapped most) right on top of the banner, and AdMob counts a control next to
// a banner as an invitation to accidental clicks
// (https://support.google.com/admob/answer/6275345). It names no distance;
// 64 px is about a fingertip and a half.
export const BANNER_GAP = 64;

// The banner itself is asked for by the screens (showScreenAds): only Home has one.
export function startAds() {
  ads.onBannerChange((height) => {
    document.body.style.paddingBottom = height > 0 ? `${height + BANNER_GAP}px` : '';
  });
  askConsentIfAdsOn();
}

// Called on every screen change; see placement.js.
export function showScreenAds(screen) {
  placeBanner(ads, screen);
}
