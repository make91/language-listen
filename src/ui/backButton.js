// Android's back button and back gesture. Once a listener is registered,
// Capacitor no longer does anything by itself on back (it would otherwise
// close the app from any screen), so each screen says what back means there
// with setBackHandler, and an open sheet puts its own close on top
// (pushBackHandler): back closes the top sheet first. With no handler (Decks,
// Listen), back sends the app to the background the way Android does at an
// app's first screen: a session keeps playing in its foreground service.
import { App } from '@capacitor/app';
import { isNative } from '../native/playback.js';

let handler = null;
const stack = [];

export function setBackHandler(fn) {
  handler = fn;
}

// Returns the function that removes it again.
export function pushBackHandler(fn) {
  stack.push(fn);
  return () => {
    const i = stack.lastIndexOf(fn);
    if (i >= 0) stack.splice(i, 1);
  };
}

export function startBackButton() {
  if (!isNative) return;
  App.addListener('backButton', () => {
    const top = stack[stack.length - 1];
    if (top) top();
    else if (handler) handler();
    else App.minimizeApp();
  });
}
