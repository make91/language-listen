import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  // Relative asset paths: the same build works at /language-listen/, /dev/language-listen/ and inside the Android app.
  base: './',
  plugins: [tailwindcss()],
  // Settings shows the version (the Android app's versionName is the same number).
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: {
    assetsInlineLimit: 0,
  },
});
