// Browser test of the files app: the real shell in headless Chromium, a real signaling
// server, a real daemon and a real WebRTC connection, all on this machine.
//
//   npm run build && node scripts/files-smoke.mjs [screenshotDir]
//
// Needs Playwright with Chromium (not a project dependency).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.resolve(process.argv[2] ?? path.join(root, '.tmp-tests', 'screens-files'));
const { Daemon, loadConfig } = await import(path.join(root, 'packages/runtime/dist/src/index.js'));
const { createSignalingServer, loadServerConfig, createLogger } = await import(path.join(root, 'packages/server/dist/src/server.js'));

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const serve = (dir, port) => new Promise((done) => {
  const server = http.createServer(async (req, res) => {
    let p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    try { if ((await stat(p)).isDirectory()) p = path.join(p, 'index.html'); const body = await readFile(p); res.writeHead(200, { 'content-type': TYPES[path.extname(p)] ?? 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end(); }
  });
  server.listen(port, '127.0.0.1', () => done(server));
});
const step = (m) => console.log(`- ${m}`);
const check = (ok, what) => { if (!ok) throw new Error(what); };

const [sigPort, shellPort, pagePort] = await Promise.all([freePort(), freePort(), freePort()]);
await mkdir(path.join(root, '.tmp-tests'), { recursive: true });
await mkdir(shots, { recursive: true });
const work = await mkdtemp(path.join(root, '.tmp-tests', 'files-browser-'));
const home = path.join(work, 'home');
const signal = createSignalingServer(loadServerConfig({}, { host: '127.0.0.1', port: sigPort }), { log: createLogger('silent') });
const servers = [];
let daemon, browser, page;
try {
  await signal.listen();
  Object.assign(process.env, { VITE_SIGNAL_URL: `ws://127.0.0.1:${sigPort}/ws`, VITE_ICE_SERVERS: '[]', VITE_BASE: '/' });
  await build({ root: path.join(root, 'packages/shell'), logLevel: 'error', build: { outDir: path.join(work, 'shell'), emptyOutDir: true } });
  execFileSync(process.execPath, [path.join(root, 'apps/files/frontend/build.mjs'), path.join(work, 'page')], { stdio: 'ignore' });
  servers.push(await serve(path.join(work, 'shell'), shellPort), await serve(path.join(work, 'page'), pagePort));

  execFileSync(process.execPath, [path.join(root, 'scripts/install-files.mjs')], { env: { ...process.env, PIFI_HOME: home } });
  const manifestPath = path.join(home, 'registered-apps/files/pifi.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, frontend: `http://127.0.0.1:${pagePort}/` }));
  const storage = path.join(home, 'app-data/files/storage');
  await mkdir(path.join(storage, 'Photos/Summer'), { recursive: true });
  await mkdir(path.join(storage, 'Projects'));
  for (const [name, size] of [['Budget 2026.xlsx', 48_213], ['Holiday video.mp4', 8_400_000], ['Lease.pdf', 312_400], ['Mixtape.mp3', 5_100_000], ['backup.tar.gz', 2_300_000], ['Talk.pptx', 940_000], ['server.py', 2_310], ['network.yaml', 640], ['Letter.docx', 22_000], ['raspios.img', 9_000_000], ['library.db', 81_000], ['mystery.xyz', 77]]) await writeFile(path.join(storage, name), Buffer.alloc(size, 7));
  await writeFile(path.join(storage, 'notes.txt'), 'first line\r\nsecond line\r\n');

  // Not dev mode for the app's sake would need https; dev only relaxes the front-end URL and the hash check.
  daemon = new Daemon({ config: loadConfig({ PIFI_HOME: home }, { dev: true, appPort: 0, controlPort: 0, logLevel: 'warn', signalUrl: `ws://127.0.0.1:${sigPort}/ws`, iceServers: [] }) });
  await daemon.start();
  for (let i = 0; i < 100 && daemon.signalingState().state !== 'online'; i++) await new Promise((r) => setTimeout(r, 50));

  browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const context = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });

  await page.goto(`http://127.0.0.1:${shellPort}/pair/#id=${daemon.identity.deviceId}&s=${daemon.pairing.create(300).secret}`);
  await page.getByRole('button', { name: 'Pair' }).click();
  await page.getByText('Online · Direct connection').waitFor({ timeout: 40_000 });
  await page.getByRole('button', { name: 'Stop' }).first().waitFor(); // autostart
  await shot('0-dashboard');
  await page.getByRole('link', { name: 'Open' }).first().click();
  await page.getByRole('button', { name: 'Open' }).click();
  const f = page.frameLocator('iframe.appframe');
  const btn = (name, exact = true) => f.getByRole('button', { name, exact });
  const status = async (text) => { await f.locator('.stext', { hasText: text }).waitFor({ timeout: 12_000 }); step(`status: ${await f.locator('.stext').textContent()}`); };
  await f.locator('.home').getByText('Storage').waitFor({ timeout: 20_000 });
  await shot('1-storage');
  step('storage locations listed');

  await f.locator('.home button', { hasText: 'Storage' }).click();
  await status('Storage: 15 items');
  await shot('2-list');
  await btn('Show as grid').click();
  await shot('3-grid');
  await btn('Show as list').click();

  // Make a folder, upload into it
  await btn('Add').click();
  await btn('New folder').click();
  await f.getByLabel('Name of the folder').fill('Inbox');
  await shot('4-new-folder');
  await btn('Create').click();
  await status('Created folder "Inbox" in Storage.');
  await f.locator('.open', { hasText: 'Inbox' }).click();
  await f.getByText('This folder is empty.').waitFor();
  const big = Buffer.from(new Uint8Array(12_000_000).map((_, i) => (i * 31) % 251));
  const sawProgress = f.locator('.now .bar').waitFor({ timeout: 20_000 }).then(() => shot('5-uploading'));
  const chooser = page.waitForEvent('filechooser');
  await btn('Add').click();
  await btn('Upload files').click();
  const png = await page.locator('.topbar').screenshot();
  await (await chooser).setFiles([{ name: 'big.bin', mimeType: 'application/octet-stream', buffer: big }, { name: 'bar.png', mimeType: 'image/png', buffer: png }]);
  await sawProgress;
  await status('Uploaded 2 files.');
  check((await readFile(path.join(storage, 'Inbox/big.bin'))).equals(big), 'uploaded bytes differ');
  step('12 MB upload arrived byte for byte');

  // View and download
  await f.locator('.open', { hasText: 'bar.png' }).click();
  await f.locator('.viewer img').waitFor();
  await f.locator('.viewer img').evaluate((img) => img.decode());
  await shot('6-image');
  await btn('Close').click();
  let saved = page.waitForEvent('download');
  await btn('Actions for big.bin').click();
  await shot('7-actions');
  await btn('Download').click();
  check((await readFile(await (await saved).path())).equals(big), 'downloaded bytes differ');
  await status('Downloaded "big.bin"');

  // Move with the folder picker, then delete and restore
  await btn('Actions for bar.png').click();
  await btn('Move to…').click();
  await f.locator('dialog').getByRole('button', { name: 'Up one folder' }).click();
  await f.locator('.picker button', { hasText: 'Photos' }).click();
  await f.getByText('Storage / Photos').waitFor();
  await btn('Move here').click();
  await status('Moved "bar.png" to Storage/Photos.');
  await btn('Actions for big.bin').click();
  await btn('Delete').click();
  await shot('8-delete');
  await btn('Move to trash').click();
  await status('Moved "big.bin" to the trash.');

  // Edit a text file; Windows line endings survive
  await btn('Up one folder').click();
  await f.locator('.open', { hasText: 'notes.txt' }).click();
  await f.locator('.viewer textarea').fill('first line\nchanged line\n');
  await btn('Save').click();
  await f.locator('button.primary:disabled:not(:has(.spin))', { hasText: 'Save' }).waitFor();
  check((await readFile(path.join(storage, 'notes.txt'), 'utf8')) === 'first line\r\nchanged line\r\n', 'edited text is wrong');
  await btn('Close').click();
  step('text file edited and saved');

  // Commands
  await btn('Commands').click();
  const type = async (line, expect) => {
    await f.locator('#cmd').fill(line);
    await f.locator('#cmd').press('Enter');
    await f.locator('.out', { hasText: expect }).waitFor({ timeout: 15_000 });
    await f.locator('.term [role=status]').waitFor({ state: 'detached' });
    step(`$ ${line}`);
  };
  await type('help', 'Move to the trash; -f deletes for good');
  await type('clear', '');
  await type('mkdir "My docs"', 'Created folder "My docs" in Storage.');
  await type('write "My docs/hi.txt" hello there', 'Created "hi.txt"');
  await type('cat "My docs/hi.txt"', 'hello there');
  await type('mv "My docs/hi.txt" "My docs/hello.txt"', 'Moved "hi.txt" to Storage/My docs as "hello.txt".');
  await type('trash', '/Storage/Inbox/big.bin');
  await type('restore 1', 'Restored "big.bin" to Storage/Inbox.');
  await status('Restored "big.bin"');
  await type('rm nothing-here', 'It was not found.');
  await type('df', 'read-only');
  await type('clear', '');
  await type('ls Photos', 'bar.png');
  await type('du Inbox', '12 MB, 1 file');
  await type('nope', 'Unknown command "nope"');
  await shot('9-commands');
  await btn('Activity').click();
  await f.locator('.jobs li').first().waitFor();
  await shot('10-activity');
  await btn('Close panel').click();
  check((await readdir(path.join(storage, 'Inbox'))).join() === 'big.bin', 'unexpected files in Inbox');

  // The Pi's own disk is visible, read-only
  await btn('All storage').click();
  await f.locator('.home button', { hasText: 'Disk' }).click();
  await status('Disk: ');
  check((await btn('Add').count()) === 0, 'Add must not be offered on a read-only disk');

  // A search
  await btn('All storage').click();
  await f.locator('.home button', { hasText: 'Storage' }).click();
  await status('Storage: ');
  await btn('Search').click();
  await f.locator('#search').fill('hello');
  await btn('Search').click();
  await status('1 found for "hello".');
  await btn('Close search').click();

  // Losing the connection and getting it back: status keeps working
  daemon.manager.restart('files');
  await page.waitForTimeout(2500);

  // Desktop, dark
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await btn('Activity').click();
  await page.waitForTimeout(400);
  await shot('11-desktop-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await btn('Close panel').click();
  await shot('12-desktop-light');
  const wide = await page.frames().find((x) => x.url().includes(`:${pagePort}`)).evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(wide <= 0, 'page scrolls sideways');
  check(problems.length === 0, `console errors:\n  ${problems.join('\n  ')}`);
  console.log(`FILES BROWSER TEST PASSED. Screenshots in ${shots}`);
} catch (err) {
  console.error('FILES BROWSER TEST FAILED:', err);
  await page?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => undefined);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await daemon?.stop();
  await signal.shutdown();
  for (const s of servers) s.close();
  await rm(work, { recursive: true, force: true });
}
