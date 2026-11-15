// The Android app's native side (android/.../NativePlaybackPlugin.kt). In a
// browser none of this exists: isNative is false and NativePlayback is null,
// and the app runs exactly as the plain website.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { saveResumeCardIndex } from '../session/progress.js';

export const isNative = Capacitor.isNativePlatform();
export const NativePlayback = isNative ? registerPlugin('NativePlayback') : null;

// The app keeps its own copy of each picked deck (the native player reads
// clips out of it with the screen off); the page parses that same copy.
export async function readDeckBytes(deckId) {
  const { path } = await NativePlayback.deckPath({ deckId });
  const response = await fetch(Capacitor.convertFileSrc(path));
  if (!response.ok) throw new Error('Could not read the stored deck.');
  return response.arrayBuffer();
}

// The native session saves the resume position itself, because the page may
// be frozen (screen off) when a card advances. Copied into the page's own
// store at startup so the settings screen's "resume" logic sees it.
export async function syncResumePositions() {
  try {
    const { positions } = await NativePlayback.getResumePositions();
    for (const [deckId, index] of Object.entries(positions ?? {})) saveResumeCardIndex(deckId, index);
  } catch (err) {
    console.warn('Language Listen: could not read resume positions from the app.', err);
  }
}
