// Settings → Theme: 'system' (the default), 'light' or 'dark'. style.css
// follows the system unless <html data-theme> says otherwise. In the Android
// app the status and navigation bar icons are switched to match.
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { loadPreferences, savePreferences } from './preferences.js';
import { isNative } from '../native/playback.js';

const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function currentTheme() {
  return loadPreferences().theme ?? 'system';
}

function isDark(theme) {
  return theme === 'dark' || (theme === 'system' && Boolean(media?.matches));
}

export function applyTheme(theme = currentTheme()) {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  const dark = isDark(theme);
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
  }
  meta.content = dark ? '#0a1a1d' : '#f4f8f7';
  // DARK means light icons on a dark background.
  if (isNative) SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
}

export function setTheme(theme) {
  savePreferences({ theme });
  applyTheme(theme);
}

export function startTheme() {
  applyTheme();
  media?.addEventListener?.('change', () => {
    if (currentTheme() === 'system') applyTheme('system');
  });
}
