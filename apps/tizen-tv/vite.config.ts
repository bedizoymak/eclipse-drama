import { defineConfig, type Plugin } from 'vite';
// Tizen loads the widget from file:// ; `type="module" crossorigin` scripts fail there (CORS on file://).
// Emit a classic IIFE bundle and strip module/crossorigin attributes from index.html.
const tizenHtml = (): Plugin => ({ name: 'tizen-html', enforce: 'post', transformIndexHtml: (html) => html.replace(/ type="module"/g, '').replace(/ crossorigin/g, '').replace(/<script /g, '<script defer ') });
export default defineConfig({
  base: './', plugins: [tizenHtml()],
  build: { target: 'chrome85', outDir: 'dist', assetsInlineLimit: 0, cssTarget: 'chrome85', modulePreload: false,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } } },
  test: { environment: 'node' } });
