// Builds the files app's page into one classic script (IIFE) plus static files.
//   node apps/files/frontend/build.mjs [outDir]   (default: ./dist next to this file)
import { build } from 'vite';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] ?? path.join(here, 'dist'));

await build({
  configFile: false,
  logLevel: 'warn',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    lib: { entry: path.join(here, 'main.jsx'), name: 'filesApp', formats: ['iife'], fileName: () => 'files.js' },
    minify: true,
  },
});
for (const f of ['index.html', 'style.css']) await copyFile(path.join(here, f), path.join(outDir, f));
console.log(`files front-end built into ${outDir}`);
