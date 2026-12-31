import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { bringEmoji } from './scripts/emoji-font.ts';

/** What a build has of PDF.js and of what is inside it, whose licenses must go with the app. */
const pdfNotices = [
  'LICENSE',
  'standard_fonts/LICENSE_FOXIT',
  'wasm/LICENSE_JBIG2',
  'wasm/LICENSE_PDFJS_JBIG2',
  'wasm/LICENSE_OPENJPEG',
  'wasm/LICENSE_PDFJS_OPENJPEG',
  'wasm/LICENSE_QCMS',
  'wasm/LICENSE_PDFJS_QCMS',
];

// The port is also in src-tauri/tauri.conf.json.
export default defineConfig({
  plugins: [
    react(),
    // Before a build and before `pnpm dev`, which so never start without it.
    { name: 'emoji-font', buildStart: () => bringEmoji() },
    {
      name: 'pdf-notices',
      generateBundle() {
        const texts = [
          ...pdfNotices.map((name) => `node_modules/pdfjs-dist/${name}`),
          'src/viewer/pdf/core-js.LICENSE',
        ].map((path) => `${path}\n\n${readFileSync(path, 'utf8').trim()}\n`);
        this.emitFile({
          type: 'asset',
          fileName: 'assets/pdfjs.LICENSE.txt',
          source: texts.join(`\n${'='.repeat(80)}\n`),
        });
      },
    },
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/crates/**', '**/target/**'] },
  },
  build: {
    target: 'safari16',
    // The first where a color can come from a `light-dark()`: that of macOS 15, which tauri.conf.json
    // asks for. For one without `light-dark()` it would be rewritten so that a part of the page can
    // no longer have a theme of its own, as a sample in the settings does.
    cssTarget: 'safari18',
    // Nothing is loaded from a data: address, which the content policy refuses.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
