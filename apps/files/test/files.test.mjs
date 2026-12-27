/** The files app under a real PiFi daemon, plus its path rules on their own. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Daemon, loadConfig } from '../../../packages/runtime/dist/src/index.js';
import { checkName, parseRoots } from '../lib/vfs.js';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(app, '../..');
let home, storage, disk, daemon;

const call = (op, payload) => daemon.manager.request('files', { op, payload });
const job = async (op, payload) => {
  let { job: j } = await call(op, payload);
  for (let i = 0; j.state === 'running' && i < 200; i++) { await new Promise((r) => setTimeout(r, 25)); ({ job: j } = await call('jobs.get', { id: j.id })); }
  return j;
};
const names = async (p, extra) => (await call('list', { path: p, ...extra })).entries.map((e) => e.name);
const code = (expected) => (e) => { assert.equal(e.appCode, expected, e.message); return true; };
const text = (...p) => readFile(path.join(storage, ...p), 'utf8');

/** Open a stream the way a phone session does. */
async function open(op, meta) {
  const chunks = [];
  let finish;
  const closed = new Promise((r) => { finish = r; });
  const s = await daemon.manager.openStream('files', op, meta, { onData: (d) => chunks.push(Buffer.from(d)), onEnd: () => finish(undefined), onAbort: finish });
  return { s, chunks, closed: closed.then((aborted) => ({ aborted, data: Buffer.concat(chunks) })) };
}
async function upload(meta, data) {
  const { s, closed } = await open('upload', { size: data.length, ...meta });
  for (let o = 0; o < data.length; o += 16384) s.write(data.subarray(o, o + 16384));
  s.end();
  const r = await closed;
  return { ...r, lines: r.data.toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}
async function download(meta) {
  const { s, closed } = await open('download', meta);
  s.end();
  const { aborted, data } = await closed;
  const nl = data.indexOf(10);
  return { aborted, head: nl < 0 ? undefined : JSON.parse(data.subarray(0, nl)), body: data.subarray(nl + 1) };
}

before(async () => {
  await mkdir(path.join(repo, '.tmp-tests'), { recursive: true });
  home = await mkdtemp(path.join(repo, '.tmp-tests', 'files-'));
  disk = await mkdtemp(path.join(repo, '.tmp-tests', 'disk-'));
  const dest = path.join(home, 'registered-apps/files');
  await cp(app, dest, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(dest, 'pifi.json'), 'utf8'));
  // "Tests" contains PiFi's own home folder, so it proves that stays hidden.
  manifest.env.FILES_ROOTS = `Storage=@data;Disk=${disk}:ro;Tests=${path.dirname(home)};Usb=${disk}/not-plugged-in`;
  await writeFile(path.join(dest, 'pifi.json'), JSON.stringify(manifest));
  daemon = new Daemon({ config: loadConfig({ PIFI_HOME: home }, { dev: true, appPort: 0, controlPort: 0, logLevel: 'silent' }), readMemory: () => ({ totalMB: 4096, availableMB: 2048 }) });
  await daemon.start();
  await daemon.manager.start('files');
  storage = path.join(home, 'app-data/files/storage');
});
after(async () => {
  await daemon?.stop();
  for (const d of [home, disk]) await rm(d, { recursive: true, force: true });
});

test('the shipped manifest settings are valid', async () => {
  const { env } = JSON.parse(await readFile(path.join(app, 'pifi.json'), 'utf8'));
  const roots = parseRoots(env.FILES_ROOTS, '/x');
  assert.deepEqual(roots.map((r) => [r.name, r.writable]), [['Storage', true], ['Disk', false]]);
  assert.throws(() => parseRoots('Oops', '/x'), /FILES_ROOTS/);
  assert.throws(() => parseRoots('A=relative/dir', '/x'), /absolute/);
  for (const bad of ['', ' ', '.', '..', 'a/b', 'a\nb', 'x'.repeat(241), '.pifi-trash']) assert.throws(() => checkName(bad), { code: 'BAD_NAME' });
});

test('view preferences are kept on the Pi', async () => {
  assert.deepEqual((await call('info')).prefs, { view: 'list', sort: 'name', desc: false, hidden: false });
  await call('prefs', { view: 'grid', sort: 'bogus', desc: true });
  assert.deepEqual((await call('info')).prefs, { view: 'grid', sort: 'name', desc: true, hidden: false });
});

test('info and the top level list the storage locations', async () => {
  const info = await call('info');
  assert.deepEqual(info.roots.map((r) => [r.name, r.writable, r.connected]), [['Storage', true, true], ['Disk', false, true], ['Tests', true, true], ['Usb', true, false]]);
  assert.ok(info.roots[0].space.total > 0 && info.memory.total > 0);
  assert.deepEqual(await names('/'), ['Storage', 'Disk', 'Tests', 'Usb']);
  await assert.rejects(call('list', { path: '/Usb' }), code('NOT_FOUND'));
});

test('make, rename, copy, move: each reports what happened', async () => {
  assert.equal((await job('mkdir', { path: '/Storage/Docs' })).message, 'Created folder "Docs" in Storage.');
  const made = await job('create', { path: '/Storage/Docs/a.txt', content: 'hello' });
  assert.equal(made.state, 'done');
  assert.equal(made.path, '/Storage/Docs/a.txt');
  const again = await job('create', { path: '/Storage/Docs/a.txt' });
  assert.deepEqual([again.state, again.code], ['failed', 'EXISTS']);
  assert.equal(await text('Docs/a.txt'), 'hello');

  assert.equal((await job('rename', { path: '/Storage/Docs/a.txt', name: 'b.txt' })).message, 'Renamed "a.txt" to "b.txt".');
  const copy = await job('copy', { paths: ['/Storage/Docs/b.txt'], to: '/Storage/Docs' });
  assert.equal(copy.path, '/Storage/Docs/b (1).txt');
  await job('mkdir', { path: '/Storage/Old' });
  const move = await job('move', { paths: ['/Storage/Docs/b.txt', '/Storage/Docs/b (1).txt'], to: '/Storage/Old' });
  assert.equal(move.message, 'Moved 2 items to Storage/Old.');
  assert.deepEqual(await names('/Storage/Old'), ['b.txt', 'b (1).txt'].sort());
  assert.deepEqual(await names('/Storage/Docs'), []);

  const named = await job('copy', { paths: ['/Storage/Old/b.txt'], to: '/Storage/Old', as: 'c.txt', conflict: 'fail' });
  assert.equal(named.path, '/Storage/Old/c.txt');
  assert.equal((await job('move', { paths: ['/Storage/Old/c.txt'], to: '/Storage/Old', as: 'd.txt' })).path, '/Storage/Old/d.txt');

  const tree = await job('copy', { paths: ['/Storage/Old'], to: '/Storage/Docs' });
  assert.equal(tree.state, 'done', tree.message);
  assert.equal(await text('Docs/Old/b.txt'), 'hello');
  const inside = await job('move', { paths: ['/Storage/Docs'], to: '/Storage/Docs/Old' });
  assert.equal(inside.state, 'failed');
  await writeFile(path.join(storage, 'Docs/b.txt'), 'other');
  assert.equal((await job('copy', { paths: ['/Storage/Docs/b.txt'], to: '/Storage/Old', conflict: 'replace' })).state, 'done');
  assert.equal(await text('Old/b.txt'), 'other');
  assert.equal((await job('move', { paths: ['/Storage/Docs/b.txt'], to: '/Storage/Old', conflict: 'fail' })).code, 'EXISTS');
  assert.equal(await text('Docs/b.txt'), 'other', 'a refused move leaves the original');
});

test('one bad item does not stop the rest, and the job says so', async () => {
  await writeFile(path.join(storage, 'x1'), '');
  await writeFile(path.join(storage, 'x2'), '');
  const j = await job('delete', { paths: ['/Storage/x1', '/Storage/nope', '/Storage/x2'] });
  assert.deepEqual([j.state, j.code], ['failed', 'PARTIAL']);
  assert.match(j.message, /^Deleted 2 of 3\. "nope": It was not found\.$/);
});

test('trash: delete, list, restore (even without its folder), empty', async () => {
  await job('mkdir', { path: '/Storage/T' });
  await job('create', { path: '/Storage/T/keep.txt', content: 'keep me' });
  assert.equal((await job('delete', { paths: ['/Storage/T/keep.txt'] })).message, 'Moved "keep.txt" to the trash.');
  await job('delete', { paths: ['/Storage/T'], permanent: true });
  assert.ok(!(await names('/Storage', { hidden: true })).some((n) => n === 'T' || n === '.pifi-trash'));
  const item = (await call('trash.list')).items.find((i) => i.name === 'keep.txt');
  const back = await job('trash.restore', { ids: [item.id] });
  assert.equal(back.message, 'Restored "keep.txt" to Storage/T.');
  assert.equal(await text('T/keep.txt'), 'keep me');
  await job('delete', { paths: ['/Storage/T'] });
  assert.equal((await job('trash.empty')).state, 'done');
  assert.equal((await call('trash.list')).total, 0);
  await assert.rejects(call('trash.restore', { ids: [] }), code('BAD_REQUEST'));
  assert.equal((await job('trash.restore', { ids: ['Storage/../../keys'] })).code, 'NOT_FOUND');
});

test('nothing escapes a root, and PiFi\'s own files stay out of reach', async () => {
  await assert.rejects(call('list', { path: '/Storage/../..' }), code('BAD_PATH'));
  await assert.rejects(call('list', { path: '/etc' }), code('NOT_FOUND'));
  await symlink('/etc', path.join(storage, 'etc-link'));
  await assert.rejects(call('list', { path: '/Storage/etc-link' }), code('FORBIDDEN'));
  await assert.rejects(call('stat', { path: '/Storage/etc-link/passwd' }), code('FORBIDDEN'));
  assert.match((await download({ paths: ['/Storage/etc-link/passwd'] })).aborted, /outside/);
  assert.equal((await job('create', { path: '/Storage/etc-link/x' })).code, 'FORBIDDEN');
  // The link itself can be deleted; its target is untouched.
  assert.equal((await job('delete', { paths: ['/Storage/etc-link'], permanent: true })).state, 'done');
  assert.ok(await stat('/etc/passwd'));

  const pifiHome = `/Tests/${path.basename(home)}`;
  assert.ok(!(await names('/Tests')).includes(path.basename(home)));
  await assert.rejects(call('list', { path: pifiHome }), code('FORBIDDEN'));
  assert.match((await download({ paths: [`${pifiHome}/admin.token`] })).aborted, /protected/);
  assert.equal((await job('delete', { paths: [pifiHome] })).code, 'FORBIDDEN');
  assert.equal((await job('delete', { paths: ['/Storage'] })).code, 'FORBIDDEN');
  const found = await call('search', { path: '/Tests', query: 'admin.token' });
  assert.deepEqual(found.entries, []);
  await mkdir(path.join(disk, '.ssh'));
  assert.deepEqual(await names('/Disk', { hidden: true }), []);
});

test('read-only locations refuse every change but can be copied from', async () => {
  await writeFile(path.join(disk, 'r.txt'), 'r');
  for (const [op, p] of [['mkdir', { path: '/Disk/n' }], ['create', { path: '/Disk/n' }], ['rename', { path: '/Disk/r.txt', name: 'q' }], ['delete', { paths: ['/Disk/r.txt'] }], ['move', { paths: ['/Disk/r.txt'], to: '/Storage' }], ['copy', { paths: ['/Disk/r.txt'], to: '/Disk' }]]) {
    assert.equal((await job(op, p)).code, 'READ_ONLY', op);
  }
  assert.match((await upload({ dir: '/Disk', name: 'u' }, Buffer.from('u'))).aborted, /read-only/);
  assert.equal((await job('copy', { paths: ['/Disk/r.txt'], to: '/Storage' })).state, 'done');
  assert.deepEqual(await readdir(disk), ['.ssh', 'r.txt']);
});

test('receiving a file: every byte, receipts, duplicate names, dates', async () => {
  await job('mkdir', { path: '/Storage/In' });
  const data = Buffer.from(new Uint8Array(1_500_000).map((_, i) => (i * 7) % 253));
  const mtime = Date.UTC(2024, 4, 5);
  const one = await upload({ dir: '/Storage/In', name: 'v.bin', mtime }, data);
  assert.ok(one.lines.some((l) => l.written > 0), 'receipts while writing');
  assert.equal(one.lines.at(-1).job.message, 'Saved "v.bin" to Storage/In.');
  assert.ok((await readFile(path.join(storage, 'In/v.bin'))).equals(data));
  assert.equal((await stat(path.join(storage, 'In/v.bin'))).mtimeMs, mtime);
  const two = await upload({ dir: '/Storage/In', name: 'v.bin' }, Buffer.alloc(0));
  assert.equal(two.lines.at(-1).job.path, '/Storage/In/v (1).bin');
  const nested = await upload({ dir: '/Storage/In', name: 'Trip/day 1/a.txt' }, Buffer.from('a'));
  assert.equal(nested.lines.at(-1).job.path, '/Storage/In/Trip/day 1/a.txt');
  assert.ok((await upload({ dir: '/Storage/In', name: '../../x' }, Buffer.from('a'))).aborted);
});

test('receiving: an interrupted or stale upload changes nothing', async () => {
  await writeFile(path.join(storage, 'In/note.txt'), 'original');
  const { s, closed } = await open('upload', { dir: '/Storage/In', name: 'note.txt', size: 100, conflict: 'replace' });
  s.write(Buffer.from('half'));
  s.end();
  assert.match((await closed).aborted, /before the whole file/);
  const gone = await open('upload', { dir: '/Storage/In', name: 'gone.bin', size: 100 });
  gone.s.write(Buffer.from('half'));
  gone.s.abort('session closed');
  const last = async () => (await call('jobs.list')).jobs[0];
  for (let i = 0; i < 100 && (await last()).state === 'running'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await last()).code, 'DISCONNECTED');
  assert.match((await upload({ dir: '/Storage/In', name: 'note.txt', conflict: 'replace', ifMtime: 5 }, Buffer.from('new'))).aborted, /changed by someone else/);
  assert.equal(await text('In/note.txt'), 'original');
  assert.ok(!(await readdir(path.join(storage, 'In'))).some((n) => n.endsWith('.part') || n.startsWith('gone')));
});

test('cancelling a transfer stops it and cleans up', async () => {
  const { s, closed } = await open('upload', { dir: '/Storage/In', name: 'c.bin', size: 1000 });
  s.write(Buffer.from('some'));
  const { jobs: [running] } = await call('jobs.list');
  assert.equal(running.state, 'running');
  await call('jobs.cancel', { id: running.id });
  assert.equal((await closed).aborted, 'Cancelled.');
  assert.equal((await job('jobs.get', { id: running.id })).state, 'cancelled');
  assert.ok(!(await readdir(path.join(storage, 'In'))).some((n) => n.includes('c.bin')));
});

test('sending one file is exact; a folder becomes a ZIP other tools can read', async () => {
  const data = await readFile(path.join(storage, 'In/v.bin'));
  const one = await download({ paths: ['/Storage/In/v.bin'] });
  assert.deepEqual([one.head.name, one.head.size, one.head.exact], ['v.bin', data.length, true]);
  assert.ok(one.body.equals(data));
  const all = await download({ paths: ['/Storage/In'] });
  assert.equal(all.aborted, undefined);
  assert.equal(all.head.name, 'In.zip');
  const file = path.join(home, 'out.zip');
  await writeFile(file, all.body);
  const listed = execFileSync('python3', ['-c', 'import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nassert z.read("In/v.bin")==open(sys.argv[2],"rb").read()\nprint("\\n".join(z.namelist()))', file, path.join(storage, 'In/v.bin')], { encoding: 'utf8' });
  assert.ok(listed.includes('In/Trip/day 1/a.txt'));
});

test('a folder with thousands of files arrives in pages that fit one frame', async () => {
  await mkdir(path.join(storage, 'Many'));
  await Promise.all(Array.from({ length: 1500 }, (_, i) => writeFile(path.join(storage, 'Many', `photo ${i} é.jpg`), '')));
  const all = [];
  for (let cursor = 0; cursor !== undefined;) {
    const page = await call('list', { path: '/Storage/Many', cursor });
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 60_000);
    assert.equal(page.total, 1500);
    all.push(...page.entries);
    cursor = page.next;
  }
  assert.deepEqual([all.length, all[2].name, all[10].name], [1500, 'photo 2 é.jpg', 'photo 10 é.jpg']);
  const found = await call('search', { path: '/Storage', query: 'PHOTO 14' });
  assert.ok(found.entries.length > 50 && found.entries.every((e) => e.path.startsWith('/Storage/Many/')));
  assert.equal((await job('measure', { path: '/Storage/Many' })).result.files, 1500);
});

test('a permission problem is explained in words', { skip: process.getuid?.() === 0 && 'root ignores permissions' }, async () => {
  await mkdir(path.join(storage, 'Locked'));
  await chmod(path.join(storage, 'Locked'), 0o500);
  const j = await job('create', { path: '/Storage/Locked/x' });
  assert.deepEqual([j.code, j.state], ['NO_PERMISSION', 'failed']);
});

test('events reach phones, and the activity list survives a restart', async () => {
  const seen = [];
  daemon.manager.on('appEvent', (a, name, data) => seen.push([name, data]));
  await job('mkdir', { path: '/Storage/Ev' });
  assert.ok(seen.some(([n, d]) => n === 'job' && d.state === 'done'));
  assert.ok(seen.some(([n, d]) => n === 'changed' && d.dirs.includes('/Storage')));
  await daemon.manager.restart('files');
  const { jobs } = await call('jobs.list');
  assert.equal(jobs[0].message, 'Created folder "Ev" in Storage.');
  assert.deepEqual((await call('jobs.clear')).jobs, []);
  await assert.rejects(call('format'), code('NOT_FOUND'));
});
