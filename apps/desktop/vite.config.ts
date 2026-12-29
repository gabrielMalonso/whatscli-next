import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { bringEmoji } from './scripts/emoji-font.ts';

// The port is also in src-tauri/tauri.conf.json.
export default defineConfig({
  plugins: [
    react(),
    // Before a build and before `pnpm dev`, which so never start without it.
    { name: 'emoji-font', buildStart: () => bringEmoji() },
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/crates/**', '**/target/**'] },
  },
  build: {
    target: 'safari16',
    // Nothing is loaded from a data: address, which the content policy refuses.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
