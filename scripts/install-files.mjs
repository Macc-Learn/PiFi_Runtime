// Installs (or updates) the files app into ${PIFI_HOME}/registered-apps/files.
//
//   PIFI_HOME=/var/lib/pifi node scripts/install-files.mjs
//
// Writes the integrity hash into its pifi.json, so it also starts outside dev mode.
// Settings you changed in the installed pifi.json (env, frontend, autostart,
// memoryMB) are kept. Files stored by the app live elsewhere and are not touched.
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { hashDirectory } = await import(path.join(root, 'packages/runtime/dist/src/index.js')).catch(() => {
  console.error('Run `npm run build` first.');
  process.exit(1);
});
const home = path.resolve(process.env.PIFI_HOME ?? './pifi-data');
const dest = path.join(home, 'registered-apps', 'files');
const manifestPath = path.join(dest, 'pifi.json');
const old = await readFile(manifestPath, 'utf8').then(JSON.parse, () => ({}));

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
for (const f of ['pifi.json', 'package.json', 'icon.svg', 'index.js', 'lib']) await cp(path.join(root, 'apps/files', f), path.join(dest, f), { recursive: true });
// The SDK comes from this checkout, so installing needs no network.
await mkdir(path.join(dest, 'node_modules/@pifi'), { recursive: true });
await symlink(path.join(root, 'packages/sdk'), path.join(dest, 'node_modules/@pifi/sdk'), 'junction');

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
for (const key of ['frontend', 'autostart', 'memoryMB']) if (old[key] !== undefined) manifest[key] = old[key];
manifest.env = { ...manifest.env, ...old.env };
manifest.hash = await hashDirectory(dest);
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`installed the files app at ${dest}`);
console.log('If PiFi is running: `pifi reload`, then `pifi restart files`.');
