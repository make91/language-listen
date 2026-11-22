// Android's back button and back gesture. Once a listener is registered,
// Capacitor no longer does anything by itself on back (it would otherwise
// close the app from any screen), so each screen says what back means there
// with setBackHandler. With no handler, the home screen and the player, back
// sends the app to the background the way Android does at an app's first
// screen: a session keeps playing in its foreground service.
import { App } from '@capacitor/app';
import { isNative } from '../native/playback.js';

let handler = null;

export function setBackHandler(fn) {
  handler = fn;
}

export function startBackButton() {
  if (!isNative) return;
  App.addListener('backButton', () => {
    if (handler) handler();
    else App.minimizeApp();
  });
}
