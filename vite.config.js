import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // Relative asset paths: the same build works at /language-listen/, /dev/language-listen/ and inside the Android app.
  base: './',
  plugins: [tailwindcss()],
  build: {
    assetsInlineLimit: 0,
  },
});
