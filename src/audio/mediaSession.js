// Registering a Media Session tells the browser this page is a media
// player, not just a script doing background work — it's what earns lock
// screen controls, Bluetooth/headset button support, and generally
// friendlier treatment from mobile OS tab/process management.
const SUPPORTED = typeof navigator !== 'undefined' && 'mediaSession' in navigator;

export function setMediaSessionHandlers({ onPlay, onPause, onStop }) {
  if (!SUPPORTED) return;
  navigator.mediaSession.setActionHandler('play', onPlay);
  navigator.mediaSession.setActionHandler('pause', onPause);
  // 'stop' isn't recognized by every browser's action-handler allowlist.
  try {
    navigator.mediaSession.setActionHandler('stop', onStop);
  } catch {
    // Non-fatal — stop is still reachable from the app's own UI.
  }
}

export function clearMediaSessionHandlers() {
  if (!SUPPORTED) return;
  for (const action of ['play', 'pause', 'stop']) {
    try {
      navigator.mediaSession.setActionHandler(action, null);
    } catch {
      // ignore — see setMediaSessionHandlers
    }
  }
}

export function updateMediaSessionMetadata({ title, artist, album }) {
  if (!SUPPORTED) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album });
}

// state is 'playing' | 'paused' | 'none'
export function setMediaSessionPlaybackState(state) {
  if (!SUPPORTED) return;
  navigator.mediaSession.playbackState = state;
}
