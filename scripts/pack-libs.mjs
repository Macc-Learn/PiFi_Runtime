// Packs the libraries third-party PiFi apps use into npm tarballs, for a GitHub release.
//
//   npm run build && node scripts/pack-libs.mjs <tag> [outDir]
//   node scripts/pack-libs.mjs --local [outDir]      (for testing: links tarballs by file path)
//
// Produces pifi-protocol-<v>.tgz, pifi-sdk-<v>.tgz and pifi-client-<v>.tgz.
// Inside the monorepo @pifi/sdk depends on "@pifi/protocol": "<version>"; that
// name isn't on npm, so the packed copy points at the protocol tarball instead:
//   https://github.com/Macc-Learn/PiFi_Runtime/releases/download/<tag>/pifi-protocol-<v>.tgz
// An app then only lists @pifi/sdk and @pifi/client (by their release URLs).
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [first, second] = process.argv.slice(2);
const local = first === '--local';
const tag = local ? undefined : first;
if (!local && !tag) {
  console.error('usage: node scripts/pack-libs.mjs <tag> [outDir]   |   node scripts/pack-libs.mjs --local [outDir]');
  process.exit(2);
}
const outDir = path.resolve(second ?? path.join(root, '.tmp-tests', 'libs'));
const base = process.env.PIFI_RELEASE_BASE ?? 'https://github.com/Macc-Learn/PiFi_Runtime/releases/download';

const PACKAGES = ['protocol', 'sdk', 'client'];
const tarballName = (name, version) => `pifi-${name}-${version}.tgz`;

await mkdir(outDir, { recursive: true });
const versions = {};
for (const name of PACKAGES) versions[name] = JSON.parse(await readFile(path.join(root, 'packages', name, 'package.json'), 'utf8')).version;
const protocolRef = local
  ? `file:${path.join(outDir, tarballName('protocol', versions.protocol))}`
  : `${base}/${tag}/${tarballName('protocol', versions.protocol)}`;

for (const name of PACKAGES) {
  const src = path.join(root, 'packages', name);
  const stage = await mkdtemp(path.join(outDir, `stage-${name}-`));
  const pkg = JSON.parse(await readFile(path.join(src, 'package.json'), 'utf8'));
  // Only what a consumer needs: no scripts, no dev tooling, built files only.
  delete pkg.scripts;
  delete pkg.devDependencies;
  if (pkg.dependencies?.['@pifi/protocol']) pkg.dependencies['@pifi/protocol'] = protocolRef;
  await writeFile(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  await cp(path.join(src, 'dist'), path.join(stage, 'dist'), {
    recursive: true,
    filter: (f) => !f.includes(`${path.sep}test`) && !f.endsWith('.tsbuildinfo'),
  });
  await cp(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'));
  const out = execFileSync('npm', ['pack', '--pack-destination', outDir, '--silent'], { cwd: stage, encoding: 'utf8' }).trim();
  await rm(stage, { recursive: true, force: true });
  console.log(`${path.join(outDir, out)}`);
}
if (tag) {
  console.log(`\nUpload these to the GitHub release "${tag}". Apps then depend on:`);
  for (const name of ['sdk', 'client']) console.log(`  "@pifi/${name}": "${base}/${tag}/${tarballName(name, versions[name])}"`);
}
