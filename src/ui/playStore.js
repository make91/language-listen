// The Android app on Google Play, offered by the website only: the website
// can't keep playing with the screen off, the app can. Not in the app itself,
// and not on iPhones and iPads, which can't install it.
//
// PLAY_LIVE stays false until the app is published on Google Play (the link
// shows "not found" before that); set it to true, build and deploy that day.
import { isNative } from '../native/playback.js';

export const PLAY_LIVE = false;
export const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.marcuskivi.languagelisten';

function isApple() {
  const ua = globalThis.navigator?.userAgent ?? '';
  // iPadOS reports itself as a Mac, with a touch screen.
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (globalThis.navigator?.maxTouchPoints ?? 0) > 1);
}

export function offerPlayApp() {
  return PLAY_LIVE && !isNative && !isApple();
}
