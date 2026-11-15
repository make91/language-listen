// Covers the ad banner's rules: no real ad unless every condition holds (a
// production build, the Android app, the switch on, consent given), the
// switch removing the banner at once, and a failed consent never guessing yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdMobProvider, BANNER_FAILED_TO_LOAD, BANNER_SIZE_CHANGED, ESTIMATED_BANNER_HEIGHT } from '../src/ads/admob.js';
import { resolveAdsConfig, TEST_BANNER_ID } from '../src/ads/config.js';
import { ConsentManager } from '../src/ads/consent.js';
import { AdsController, shouldUseRealAds } from '../src/ads/controller.js';

// A stand-in for the AdMob plugin that records every call.
function fakePlugin() {
  const calls = [];
  const listeners = {};
  const record = (name) => async (arg) => void calls.push(arg === undefined ? name : [name, arg]);
  return {
    calls,
    names: () => calls.map((c) => (Array.isArray(c) ? c[0] : c)),
    emit: (event, info) => listeners[event]?.(info),
    initialize: record('initialize'),
    showBanner: record('showBanner'),
    hideBanner: record('hideBanner'),
    resumeBanner: record('resumeBanner'),
    removeBanner: record('removeBanner'),
    addListener: async (event, fn) => {
      listeners[event] = fn;
      return { remove: async () => delete listeners[event] };
    },
  };
}

function controller({ mode = 'production', isNative = true, adsEnabled = true } = {}) {
  const plugin = fakePlugin();
  const config = resolveAdsConfig({});
  const ads = new AdsController({ mode, isNative, adsEnabled, createRealProvider: () => new AdMobProvider(plugin, config) });
  return { ads, plugin };
}

test('real ads need a production build, the app, the switch on and consent', () => {
  const all = { mode: 'production', isNative: true, adsEnabled: true, canRequestAds: true };
  assert.equal(shouldUseRealAds(all), true);
  assert.equal(shouldUseRealAds({ ...all, mode: 'development' }), false);
  assert.equal(shouldUseRealAds({ ...all, isNative: false }), false);
  assert.equal(shouldUseRealAds({ ...all, adsEnabled: false }), false);
  assert.equal(shouldUseRealAds({ ...all, canRequestAds: false }), false);
});

test('no banner is requested before consent, and one is once consent arrives', async () => {
  const { ads, plugin } = controller();
  await ads.showBanner();
  assert.deepEqual(plugin.calls, []);
  assert.equal(ads.bannerHeight, 0);

  await ads.setCanRequestAds(true);
  assert.deepEqual(plugin.names(), ['initialize', 'showBanner']);
  assert.equal(ads.bannerHeight, ESTIMATED_BANNER_HEIGHT);
});

test('turning the switch off removes the banner, and on brings it back', async () => {
  const { ads, plugin } = controller();
  const heights = [];
  ads.onBannerChange((h) => heights.push(h));
  await ads.showBanner();
  await ads.setCanRequestAds(true);
  plugin.emit(BANNER_SIZE_CHANGED, { height: 52 });
  assert.equal(ads.bannerHeight, 52);

  await ads.setAdsEnabled(false);
  assert.equal(plugin.names().at(-1), 'removeBanner');
  assert.equal(ads.active.kind, 'noop');
  assert.equal(ads.bannerHeight, 0);

  await ads.setAdsEnabled(true);
  assert.equal(plugin.names().at(-1), 'showBanner');
  assert.equal(heights.at(0), ESTIMATED_BANNER_HEIGHT);
  assert.equal(heights.at(-1), ESTIMATED_BANNER_HEIGHT);
  assert.ok(heights.includes(0));
});

test('with ads switched off at start-up, consent alone shows nothing', async () => {
  const { ads, plugin } = controller({ adsEnabled: false });
  await ads.showBanner();
  await ads.setCanRequestAds(true);
  assert.deepEqual(plugin.calls, []);
});

test('a browser or a development build never loads the plugin', async () => {
  for (const opts of [{ isNative: false }, { mode: 'development' }]) {
    const { ads, plugin } = controller(opts);
    await ads.showBanner();
    await ads.setCanRequestAds(true);
    assert.deepEqual(plugin.calls, []);
    assert.equal(ads.bannerHeight, 0);
  }
});

test('a banner that failed to load is created anew, not resumed', async () => {
  const plugin = fakePlugin();
  const provider = new AdMobProvider(plugin, resolveAdsConfig({}));
  await provider.showBanner();
  plugin.emit(BANNER_FAILED_TO_LOAD, {});
  assert.equal(provider.bannerHeight, 0);
  await provider.showBanner();
  assert.deepEqual(plugin.names(), ['initialize', 'showBanner', 'showBanner']);
});

test('a size report while the banner is hidden is ignored', async () => {
  const plugin = fakePlugin();
  const provider = new AdMobProvider(plugin, resolveAdsConfig({}));
  await provider.showBanner();
  await provider.hideBanner();
  plugin.emit(BANNER_SIZE_CHANGED, { height: 50 });
  assert.equal(provider.bannerHeight, 0);
  await provider.showBanner();
  assert.equal(plugin.names().at(-1), 'resumeBanner');
});

test('the banner ID falls back to the test one unless a real one is given', () => {
  assert.deepEqual(resolveAdsConfig({}), { bannerId: TEST_BANNER_ID, isTesting: true });
  assert.deepEqual(resolveAdsConfig({ VITE_ADMOB_BANNER_ID: 'not-an-id' }), { bannerId: TEST_BANNER_ID, isTesting: true });
  const real = 'ca-app-pub-1234567890123456/1234567890';
  assert.deepEqual(resolveAdsConfig({ VITE_ADMOB_BANNER_ID: ` ${real} ` }), { bannerId: real, isTesting: false });
});

function consentWith(platform) {
  const verdicts = [];
  const manager = new ConsentManager({ platform, onCanRequestAds: (v) => verdicts.push(v) });
  return { manager, verdicts };
}

test('consent shows the form when one is required, and passes its verdict on', async () => {
  let shown = 0;
  const { manager, verdicts } = consentWith({
    requestInfo: async () => ({ status: 'REQUIRED', canRequestAds: false, formAvailable: true, privacyOptionsRequired: true }),
    showConsentForm: async () => {
      shown++;
      return { status: 'OBTAINED', canRequestAds: true, formAvailable: true, privacyOptionsRequired: true };
    },
  });
  const state = await manager.gather();
  assert.equal(shown, 1);
  assert.equal(state.canRequestAds, true);
  assert.equal(state.privacyOptionsRequired, true);
  assert.deepEqual(verdicts, [true]);
});

test('a failed consent flow never lets ads load', async () => {
  const { manager, verdicts } = consentWith({
    requestInfo: async () => {
      throw new Error('offline');
    },
  });
  const state = await manager.gather();
  assert.equal(state.phase, 'error');
  assert.deepEqual(verdicts, [false]);
});
