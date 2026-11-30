/**
 * Builds the status page (packages/server/status) into dist/status. Three.js is
 * bundled and tree-shaken here, so the running server needs no extra dependency
 * and the page loads nothing from other sites.
 */
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'status',
  base: './',
  logLevel: 'warn',
  build: { outDir: '../dist/status', emptyOutDir: true, target: 'es2020', assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
});
