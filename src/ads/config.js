// Ad unit configuration. The repo only ever holds Google's official TEST IDs
// (https://developers.google.com/admob/android/test-ads); the real ones come
// in at release time (scripts/build-release): VITE_ADMOB_BANNER_ID for the
// page, ADMOB_APP_ID for AndroidManifest through Gradle. Same scheme as
// Perillä and Dustwise.

export const TEST_ADMOB_APP_ID = 'ca-app-pub-3940256099942544~3347511713';
export const TEST_BANNER_ID = 'ca-app-pub-3940256099942544/9214589741';

const TEST_PUBLISHER = 'ca-app-pub-3940256099942544';
const AD_UNIT_RE = /^ca-app-pub-\d{16}\/\d{10}$/;

export function isTestAdUnit(id) {
  return id.startsWith(`${TEST_PUBLISHER}/`);
}

export function isValidAdUnitId(id) {
  return AD_UNIT_RE.test(id);
}

// A missing or malformed banner ID falls back to the test one, and the plugin
// is then told to request test ads, so a build can never show real ads by accident.
export function resolveAdsConfig(env = {}) {
  const given = env.VITE_ADMOB_BANNER_ID?.trim();
  const bannerId = given && isValidAdUnitId(given) ? given : TEST_BANNER_ID;
  return { bannerId, isTesting: isTestAdUnit(bannerId) };
}
