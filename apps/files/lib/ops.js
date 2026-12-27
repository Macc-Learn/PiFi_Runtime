/** What the files app can do. Requests answer at once; changes run as jobs (see jobs.js). */
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readFile, readdir, readlink, rename, rm, rmdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { FilesError, explain } from './errors.js';
import { TRASH_DIR, baseOf, checkName, isInside, joinV, parentOf } from './vfs.js';
import { ZIP_MAX_BYTES, ZIP_MAX_ENTRIES, zip } from './zip.js';

/** Replies must fit one 64 KiB data-channel frame, so long lists are sent in pages. */
const PAGE_BYTES = 44 * 1024;
const SEARCH_LIMIT = 200;
const SEARCH_MS = 8000;
const ACK_EVERY = 256 * 1024;
const TRASH_ID = /^[a-z0-9]+-[a-f0-9]{8}$/;

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const place = (vpath) => vpath.slice(1);
const count = (n, one = 'item') => `${n} ${one}${n === 1 ? '' : 's'}`;
const jsonBytes = (v) => Buffer.byteLength(JSON.stringify(v));
const describe = (paths) => (paths.length === 1 ? `"${baseOf(paths[0])}"` : count(paths.length));
const exists = (p) => lstat(p).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });

function pathList(value) {
  const paths = Array.isArray(value) ? value : value === undefined ? [] : [value];
  if (paths.length === 0 || paths.length > 1000 || paths.some((p) => typeof p !== 'string')) throw new FilesError('BAD_REQUEST', 'Choose at least one item (1000 at most).');
  return [...new Set(paths)];
}

/** "a.txt" -> "a (1).txt", "backup.tar.gz" -> "backup (1).tar.gz" */
function numbered(name, n, isDir) {
  const tar = /\.tar\.[a-z0-9]+$/i.exec(name);
  const ext = isDir ? '' : tar ? tar[0] : path.extname(name);
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

/**
 * Pick the final name in a folder and hold it with an empty placeholder, so two
 * operations can't choose the same one and nothing is overwritten by accident.
 * conflict: 'rename' (keep both), 'replace' (files only) or 'fail'.
 */
async function claim(dir, name, isDir, conflict) {
  checkName(name);
  for (let n = 0; n < 10_000; n++) {
    const candidate = n === 0 ? name : numbered(name, n, isDir);
    const real = path.join(dir, candidate);
    try {
      if (isDir) await mkdir(real);
      else await (await open(real, 'wx', 0o644)).close();
      return { real, name: candidate, placeholder: true };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (conflict === 'replace') {
        if (isDir || (await lstat(real)).isDirectory()) throw new FilesError('EXISTS', `A folder can't be replaced: "${name}" already exists there.`);
        return { real, name: candidate, placeholder: false };
      }
      if (conflict !== 'rename') throw new FilesError('EXISTS', `"${name}" already exists there.`);
    }
  }
  throw new FilesError('EXISTS', `"${name}" already exists there.`);
}

async function unclaim(target, isDir) {
  if (!target.placeholder) return;
  await (isDir ? rmdir(target.real) : rm(target.real)).catch(() => undefined);
}

/** Move `from` onto a claimed name. */
async function settle(from, target, isDir) {
  if (isDir && process.platform === 'win32') await rmdir(target.real); // Windows won't rename over an empty folder
  await rename(from, target.real);
}

const partName = (dir, name) => path.join(dir, `.${name.slice(0, 40)}.${randomBytes(4).toString('hex')}.part`);

const cleanPrefs = (p) => ({
  view: p.view === 'grid' ? 'grid' : 'list',
  sort: ['name', 'size', 'mtime', 'type'].includes(p.sort) ? p.sort : 'name',
  desc: p.desc === true,
  hidden: p.hidden === true,
});

export class Files {
  constructor({ vfs, jobs, trashDays = 30 }) {
    this.vfs = vfs;
    this.jobs = jobs;
    this.trashDays = trashDays;
    this.prefsFile = path.join(vfs.dataDir, 'prefs.json');
  }

  /** Requests, by op name. */
  handle(op, p = {}) {
    p ??= {};
    switch (op) {
      case 'info': return this.info();
      case 'prefs': return this.savePrefs(p);
      case 'list': return this.list(p);
      case 'stat': return this.stat(p);
      case 'search': return this.search(p);
      case 'measure': return this.measure(p);
      case 'mkdir': return this.mkdir(p);
      case 'create': return this.create(p);
      case 'rename': return this.rename(p);
      case 'move': return this.transfer('move', p);
      case 'copy': return this.transfer('copy', p);
      case 'delete': return this.remove(p);
      case 'trash.list': return this.trashList(p);
      case 'trash.restore': return this.trashRestore(p);
      case 'trash.empty': return this.trashEmpty(p);
      case 'jobs.list': return { jobs: this.jobPage() };
      case 'jobs.get': return { job: this.jobs.get(p.id) };
      case 'jobs.cancel': return { job: this.jobs.cancel(p.id) };
      case 'jobs.clear': return this.jobs.clear().then(() => ({ jobs: this.jobPage() }));
      default: throw new FilesError('NOT_FOUND', `Unknown operation "${op}".`);
    }
  }

  jobPage() {
    const out = [];
    let bytes = 0;
    for (const job of this.jobs.list()) {
      bytes += jsonBytes(job);
      if (bytes > PAGE_BYTES) break;
      out.push(job);
    }
    return out;
  }

  // ---- looking ------------------------------------------------------------

  async info() {
    const roots = await Promise.all(this.vfs.roots.map(async (r) => {
      const real = await this.vfs.mount(r);
      return { name: r.name, path: `/${r.name}`, writable: r.writable, connected: Boolean(real), space: real ? await this.vfs.space(real) : undefined };
    }));
    return { roots, memory: { total: os.totalmem(), free: await availableMemory() }, trashDays: this.trashDays, prefs: await this.prefs() };
  }

  /** How the page shows lists. Kept here because a sandboxed page has no storage of its own. */
  async prefs() {
    try { return cleanPrefs(JSON.parse(await readFile(this.prefsFile, 'utf8'))); } catch { return cleanPrefs({}); }
  }

  async savePrefs(p) {
    const prefs = cleanPrefs(p);
    await writeFile(this.prefsFile, JSON.stringify(prefs), { mode: 0o600 });
    return prefs;
  }

  async entry(real, name, root) {
    const info = await lstat(real);
    let target = info;
    const link = info.isSymbolicLink();
    if (link) {
      // Say what a link leads to only if it may be followed.
      const at = await this.vfs.locateReal(real, root).catch(() => undefined);
      target = at ? await stat(at).catch(() => info) : info;
    }
    const type = target.isDirectory() ? 'dir' : target.isFile() ? 'file' : 'other';
    return { name, type, size: type === 'file' ? target.size : 0, mtime: Math.floor(target.mtimeMs), ...(link ? { link: true } : {}) };
  }

  async list({ path: vpath = '/', sort = 'name', desc = false, hidden = false, cursor = 0 }) {
    if (this.vfs.parse(vpath).length === 0) {
      const { roots } = await this.info();
      return { path: '/', writable: false, total: roots.length, entries: roots.map((r) => ({ name: r.name, type: 'dir', size: 0, mtime: 0, root: true })) };
    }
    const at = await this.vfs.locateDir(vpath);
    const names = (await readdir(at.real)).filter((n) => (hidden || !n.startsWith('.')) && !this.vfs.blocked(path.join(at.real, n), at.root));
    const entries = [];
    for (let i = 0; i < names.length; i += 64) {
      const some = await Promise.all(names.slice(i, i + 64).map((n) => this.entry(path.join(at.real, n), n, at.root).catch(() => undefined)));
      entries.push(...some.filter(Boolean)); // one that vanished meanwhile is simply not listed
    }
    const ext = (n) => path.extname(n).toLowerCase();
    const by = {
      name: () => 0,
      size: (a, b) => a.size - b.size,
      mtime: (a, b) => a.mtime - b.mtime,
      type: (a, b) => collator.compare(ext(a.name), ext(b.name)),
    }[sort];
    if (!by) throw new FilesError('BAD_REQUEST', `Can't sort by "${sort}".`);
    entries.sort((a, b) => (b.type === 'dir') - (a.type === 'dir') || (by(a, b) || collator.compare(a.name, b.name)) * (desc ? -1 : 1));
    const start = Math.max(0, Math.floor(Number(cursor)) || 0);
    const page = [];
    let bytes = 0;
    for (const e of entries.slice(start)) {
      bytes += jsonBytes(e) + 1;
      if (bytes > PAGE_BYTES && page.length) break;
      page.push(e);
    }
    const next = start + page.length;
    return { path: at.vpath, writable: at.root.writable, total: entries.length, entries: page, ...(next < entries.length ? { next } : {}) };
  }

  async stat({ path: vpath }) {
    const at = await this.vfs.locate(vpath, { follow: false });
    const info = await lstat(at.real);
    return {
      path: at.vpath,
      ...(await this.entry(at.real, baseOf(at.vpath), at.root)),
      mode: (info.mode & 0o777).toString(8).padStart(3, '0'),
      created: Math.floor(info.birthtimeMs),
      writable: at.root.writable,
    };
  }

  async search({ path: vpath, query, hidden = false }) {
    const needle = String(query ?? '').trim().toLowerCase();
    if (!needle) throw new FilesError('BAD_REQUEST', 'Enter something to search for.');
    const at = await this.vfs.locateDir(vpath);
    const deadline = Date.now() + SEARCH_MS;
    const entries = [];
    let bytes = 0;
    let complete = true;
    for await (const { real, entry } of this.vfs.walk(at.real, at.root, () => undefined)) {
      if (Date.now() > deadline || entries.length >= SEARCH_LIMIT || bytes > PAGE_BYTES) { complete = false; break; }
      if (!entry.name.toLowerCase().includes(needle)) continue;
      const rel = path.relative(at.real, real).split(path.sep).join('/');
      if (!hidden && rel.split('/').some((s) => s.startsWith('.'))) continue;
      const e = await this.entry(real, entry.name, at.root).catch(() => undefined);
      if (!e) continue;
      const found = { ...e, path: joinV(at.vpath, rel) };
      bytes += jsonBytes(found) + 1;
      entries.push(found);
    }
    return { path: at.vpath, entries, complete };
  }

  measure({ path: vpath }) {
    return this.jobs.run('measure', `Measure ${describe([String(vpath)])}`, async (ctx) => {
      const at = await this.vfs.locate(vpath);
      const size = await this.tally(at, ctx);
      return { message: `Counted "${baseOf(at.vpath)}": ${count(size.files, 'file')}, ${count(size.dirs, 'folder')}.`, path: at.vpath, result: size };
    });
  }

  /** Files, folders and bytes in one item (itself included, for a file). */
  async tally(at, ctx) {
    const sum = { files: 0, dirs: 0, bytes: 0, skipped: 0 };
    const info = await lstat(at.real);
    if (!info.isDirectory()) return { files: 1, dirs: 0, bytes: info.isFile() ? info.size : 0, skipped: 0 };
    for await (const { real, entry } of this.vfs.walk(at.real, at.root, () => { sum.skipped++; })) {
      ctx.check();
      if (entry.isDirectory()) sum.dirs++;
      else {
        sum.files++;
        if (entry.isFile()) sum.bytes += (await lstat(real).catch(() => ({ size: 0 }))).size;
      }
      if ((sum.files + sum.dirs) % 200 === 0) ctx.progress(sum.files + sum.dirs, 0);
    }
    return sum;
  }

  // ---- changing -----------------------------------------------------------

  /** Do `work` for each path; one failure doesn't stop the rest, but the job then says so. */
  async each(ctx, paths, verb, work, pathOf = (p) => p) {
    const changed = [];
    const errors = [];
    let last;
    for (const [i, p] of paths.entries()) {
      ctx.check();
      try {
        last = await work(p, i);
        changed.push(parentOf(pathOf(p)));
      } catch (err) {
        if (ctx.signal.aborted) throw Object.assign(new FilesError('CANCELLED', 'Cancelled.'), { changed });
        if (paths.length === 1) throw err;
        errors.push(`"${baseOf(pathOf(p))}": ${explain(err).message}`);
      }
    }
    if (errors.length) {
      const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : '';
      throw Object.assign(new FilesError('PARTIAL', `${verb} ${paths.length - errors.length} of ${paths.length}. ${errors[0]}${more}`), { changed });
    }
    return { changed, last };
  }

  mkdir({ path: vpath }) {
    return this.jobs.run('mkdir', `New folder ${describe([String(vpath)])}`, async () => {
      const dir = await this.vfs.locateDir(parentOf(this.clean(vpath)), { write: true });
      const target = await claim(dir.real, baseOf(this.clean(vpath)), true, 'fail');
      return { message: `Created folder "${target.name}" in ${place(dir.vpath)}.`, path: joinV(dir.vpath, target.name), changed: [dir.vpath] };
    });
  }

  create({ path: vpath, content = '' }) {
    return this.jobs.run('create', `New file ${describe([String(vpath)])}`, async () => {
      if (typeof content !== 'string') throw new FilesError('BAD_REQUEST', 'The content must be text.');
      const dir = await this.vfs.locateDir(parentOf(this.clean(vpath)), { write: true });
      const target = await claim(dir.real, baseOf(this.clean(vpath)), false, 'fail');
      if (content) {
        await writeFile(target.real, content).catch(async (err) => { await unclaim(target, false); throw err; });
      }
      return { message: `Created "${target.name}" in ${place(dir.vpath)}.`, path: joinV(dir.vpath, target.name), changed: [dir.vpath] };
    });
  }

  clean(vpath) {
    return `/${this.vfs.parse(vpath).join('/')}`;
  }

  rename({ path: vpath, name }) {
    return this.jobs.run('rename', `Rename ${describe([String(vpath)])}`, async () => {
      const at = await this.vfs.locateForRemoval(vpath);
      const isDir = (await lstat(at.real)).isDirectory();
      const dir = path.dirname(at.real);
      const old = baseOf(at.vpath);
      checkName(name);
      const target = path.join(dir, name);
      const done = { message: `Renamed "${old}" to "${name}".`, path: joinV(parentOf(at.vpath), name), changed: [parentOf(at.vpath)] };
      // exFAT and other USB disks ignore case, so "a.txt" -> "A.txt" finds itself there.
      if (name !== old && name.toLowerCase() === old.toLowerCase() && (await exists(target))) {
        const [a, b] = await Promise.all([lstat(at.real), lstat(target)]);
        if (a.ino === b.ino && a.dev === b.dev) { await rename(at.real, target); return done; }
      }
      const slot = await claim(dir, name, isDir, 'fail');
      await settle(at.real, slot, isDir).catch(async (err) => { await unclaim(slot, isDir); throw err; });
      return done;
    });
  }

  transfer(kind, { paths, to, conflict = 'rename', as }) {
    const list = pathList(paths);
    if (as !== undefined && list.length > 1) throw new FilesError('BAD_REQUEST', 'Only one item can be given a new name.');
    const moving = kind === 'move';
    if (!['rename', 'replace', 'fail'].includes(conflict)) throw new FilesError('BAD_REQUEST', `Unknown conflict rule "${conflict}".`);
    return this.jobs.run(kind, `${moving ? 'Move' : 'Copy'} ${describe(list)} to ${place(this.clean(to))}`, async (ctx) => {
      const dest = await this.vfs.locateDir(to, { write: true });
      let skipped = 0;
      const progress = { done: 0, total: 0 };
      const { changed, last } = await this.each(ctx, list, moving ? 'Moved' : 'Copied', async (p, i) => {
        const from = moving ? await this.vfs.locateForRemoval(p) : await this.vfs.locate(p, { follow: false });
        const isDir = (await lstat(from.real)).isDirectory();
        if (isDir && isInside(from.real, dest.real)) throw new FilesError('BAD_REQUEST', "A folder can't be put inside itself.");
        const name = as ?? baseOf(from.vpath);
        const samePlace = path.dirname(from.real) === dest.real;
        if (moving && samePlace && name === baseOf(from.vpath)) throw new FilesError('EXISTS', 'It is already in that folder.');
        if (samePlace && conflict === 'replace' && name === baseOf(from.vpath)) throw new FilesError('EXISTS', "A file can't replace itself.");

        if (moving) {
          const slot = await claim(dest.real, name, isDir, conflict);
          try {
            await settle(from.real, slot, isDir);
            ctx.progress(i + 1, list.length);
            return joinV(dest.vpath, slot.name);
          } catch (err) {
            await unclaim(slot, isDir);
            if (err.code !== 'EXDEV') throw err; // another disk: copy, then delete the original
          }
        }
        const size = await this.tally(from, ctx);
        if (moving && size.skipped) throw new FilesError('FORBIDDEN', 'It contains files that can\'t be moved to another disk.');
        await this.vfs.requireSpace(dest.real, size.bytes);
        progress.total += size.bytes;
        ctx.progress(progress.done, progress.total, 'bytes');
        const slot = await claim(dest.real, name, isDir, conflict);
        // Copied under a temporary name, so a half-finished copy never looks finished.
        const part = partName(dest.real, slot.name);
        try {
          const left = await this.copyTree(from, part, ctx, progress);
          skipped += left;
          if (moving && left) throw new FilesError('FAILED', 'Some files could not be copied, so the original was kept.');
          await settle(part, slot, isDir);
        } catch (err) {
          await rm(part, { recursive: true, force: true });
          await unclaim(slot, isDir);
          throw err;
        }
        if (moving) await rm(from.real, { recursive: true });
        return joinV(dest.vpath, slot.name);
      }).catch((err) => { err.changed?.push(dest.vpath); throw err; });
      const kept = list.length === 1 && baseOf(last) !== baseOf(list[0]) ? ` as "${baseOf(last)}"` : '';
      return {
        message: `${moving ? 'Moved' : 'Copied'} ${describe(list)} to ${place(dest.vpath)}${kept}.${skipped ? ` Skipped ${count(skipped, 'protected or special file')}.` : ''}`,
        path: list.length === 1 ? last : dest.vpath,
        changed: moving ? [...changed, dest.vpath] : [dest.vpath],
      };
    });
  }

  /** Copy one item to a real path that doesn't exist yet. Returns how many entries were skipped. */
  async copyTree(from, target, ctx, progress) {
    let skipped = 0;
    const dirs = [];
    const one = async (real, to) => {
      ctx.check();
      const info = await lstat(real);
      if (info.isSymbolicLink()) return symlink(await readlink(real), to);
      if (info.isDirectory()) { await mkdir(to); dirs.push([to, info]); return undefined; }
      if (!info.isFile()) { skipped++; return undefined; } // sockets, pipes, devices
      if (info.size < 256 * 1024) {
        await copyFile(real, to);
        progress.done += info.size;
        ctx.progress(progress.done, progress.total, 'bytes');
      } else {
        const source = createReadStream(real, { highWaterMark: 256 * 1024 });
        source.on('data', (c) => { progress.done += c.length; ctx.progress(progress.done, progress.total, 'bytes'); });
        await pipeline(source, createWriteStream(to, { flags: 'wx' }), { signal: ctx.signal });
      }
      await this.keepAttributes(to, info);
      return undefined;
    };
    await one(from.real, target);
    if ((await lstat(from.real)).isDirectory()) {
      for await (const { real } of this.vfs.walk(from.real, from.root, () => { skipped++; })) await one(real, path.join(target, path.relative(from.real, real)));
      // Folder dates last: adding files changes them.
      for (const [to, info] of dirs.reverse()) await this.keepAttributes(to, info);
    } else if (skipped) {
      throw new FilesError('BAD_REQUEST', 'This is not a regular file.');
    }
    return skipped;
  }

  /** Dates and permissions; FAT disks refuse some of this, which is fine. */
  async keepAttributes(real, info) {
    await chmod(real, (info.mode & 0o777) | (info.isDirectory() ? 0o700 : 0o600)).catch(() => undefined);
    await utimes(real, info.atime, info.mtime).catch(() => undefined);
  }

  remove({ paths, permanent = false }) {
    const list = pathList(paths);
    const forever = permanent === true;
    return this.jobs.run('delete', `Delete ${describe(list)}`, async (ctx) => {
      const { changed } = await this.each(ctx, list, 'Deleted', async (p, i) => {
        const at = await this.vfs.locateForRemoval(p);
        if (forever) await rm(at.real, { recursive: true });
        else await this.toTrash(at);
        ctx.progress(i + 1, list.length);
      });
      return { message: forever ? `Deleted ${describe(list)} for good.` : `Moved ${describe(list)} to the trash.`, changed };
    });
  }

  // ---- trash --------------------------------------------------------------
  // <root>/.pifi-trash/<id>/item holds the deleted thing, info.json where it came from.

  async toTrash(at) {
    const info = await this.entry(at.real, baseOf(at.vpath), at.root);
    const dir = path.join(at.root.real, TRASH_DIR, `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      await writeFile(path.join(dir, 'info.json'), JSON.stringify({ ...info, path: at.vpath, deletedAt: Date.now() }));
      await rename(at.real, path.join(dir, 'item'));
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      if (err.code === 'EXDEV') throw new FilesError('CROSS_DEVICE', "It is on another disk, so it can't go to the trash. Delete it permanently instead.");
      throw err;
    }
  }

  async *trashItems() {
    for (const root of this.vfs.roots) {
      if (!root.writable || !(await this.vfs.mount(root))) continue;
      const base = path.join(root.real, TRASH_DIR);
      for (const id of await readdir(base).catch(() => [])) {
        if (!TRASH_ID.test(id)) continue;
        try {
          const info = JSON.parse(await readFile(path.join(base, id, 'info.json'), 'utf8'));
          yield { id: `${root.name}/${id}`, dir: path.join(base, id), info };
        } catch { /* half-written by a crash: leave it alone */ }
      }
    }
  }

  async trashList({ cursor = 0 }) {
    const items = [];
    for await (const { id, info } of this.trashItems()) items.push({ id, name: info.name, type: info.type, size: info.size, path: info.path, deletedAt: info.deletedAt });
    items.sort((a, b) => b.deletedAt - a.deletedAt);
    const start = Math.max(0, Math.floor(Number(cursor)) || 0);
    const page = [];
    let bytes = 0;
    for (const item of items.slice(start)) {
      bytes += jsonBytes(item) + 1;
      if (bytes > PAGE_BYTES && page.length) break;
      page.push(item);
    }
    const next = start + page.length;
    return { items: page, total: items.length, days: this.trashDays, ...(next < items.length ? { next } : {}) };
  }

  async pickTrash(ids) {
    const wanted = new Set(pathList(ids));
    const found = [];
    for await (const item of this.trashItems()) if (wanted.has(item.id)) found.push(item);
    if (found.length === 0) throw new FilesError('NOT_FOUND', 'That is no longer in the trash.');
    return found;
  }

  trashRestore({ ids }) {
    const list = pathList(ids);
    return this.jobs.run('restore', `Restore ${count(list.length)}`, async (ctx) => {
      const items = await this.pickTrash(list);
      const byPath = new Map(items.map((i) => [i.id, i]));
      let where = '';
      const { changed } = await this.each(ctx, [...byPath.keys()], 'Restored', async (id, i) => {
        const { dir, info } = byPath.get(id);
        const parent = await this.vfs.ensureDir(parentOf(info.path)); // its folder may be gone too
        const item = path.join(dir, 'item');
        const isDir = (await lstat(item)).isDirectory();
        const slot = await claim(parent.real, baseOf(info.path), isDir, 'rename');
        await settle(item, slot, isDir).catch(async (err) => { await unclaim(slot, isDir); throw err; });
        await rm(dir, { recursive: true });
        where = joinV(parent.vpath, slot.name);
        ctx.progress(i + 1, items.length);
      }, (id) => byPath.get(id).info.path);
      const what = items.length === 1 ? `"${baseOf(where)}" to ${place(parentOf(where))}` : count(items.length);
      return { message: `Restored ${what}.`, path: where, changed };
    });
  }

  trashEmpty({ ids }) {
    return this.jobs.run('empty', ids ? `Delete ${count(pathList(ids).length)} from the trash` : 'Empty the trash', async (ctx) => {
      const items = [];
      if (ids) items.push(...await this.pickTrash(ids));
      else for await (const item of this.trashItems()) items.push(item);
      for (const [i, item] of items.entries()) {
        ctx.check();
        await rm(item.dir, { recursive: true });
        ctx.progress(i + 1, items.length);
      }
      return { message: `Deleted ${count(items.length)} for good.` };
    });
  }

  /** Remove what has been in the trash longer than `trashDays` (0 keeps everything). */
  async expireTrash() {
    if (!this.trashDays) return 0;
    let n = 0;
    for await (const item of this.trashItems()) {
      if (!(item.info.deletedAt < Date.now() - this.trashDays * 86_400_000)) continue;
      await rm(item.dir, { recursive: true, force: true }).then(() => { n++; }, () => undefined);
    }
    return n;
  }

  // ---- streams ------------------------------------------------------------

  /**
   * Phone -> Pi. meta: { dir, name, size, mtime?, conflict?, ifMtime? }; `name` may be
   * a relative path ("Trip/day 1/a.jpg") when a whole folder is sent.
   *
   * The Pi answers on the same stream with JSON lines: {"written":N} as bytes reach
   * the disk (the page never runs more than a few MB ahead of that, so a slow SD card
   * can't fill the Pi's memory), then {"job":…}. The file appears under its real name
   * only when every byte has arrived.
   */
  async upload(stream, meta = {}) {
    const say = (o) => stream.write(Buffer.from(`${JSON.stringify(o)}\n`));
    const name = String(meta?.name ?? '');
    const job = this.jobs.start('receive', `Upload "${baseOf(name)}"`, async (ctx) => {
      const { size, conflict = 'rename', mtime, ifMtime } = meta;
      if (!Number.isSafeInteger(size) || size < 0) throw new FilesError('BAD_REQUEST', 'The file size is missing.');
      if (!['rename', 'replace', 'fail'].includes(conflict)) throw new FilesError('BAD_REQUEST', `Unknown conflict rule "${conflict}".`);
      const parts = this.vfs.parse(name).map(checkName);
      if (parts.length === 0) throw new FilesError('BAD_NAME', 'The file has no name.');
      ctx.progress(0, size, 'bytes');
      const base = await this.vfs.locateDir(meta.dir, { write: true });
      const dir = parts.length > 1 ? await this.vfs.ensureDir(joinV(base.vpath, ...parts.slice(0, -1))) : base;
      await this.vfs.requireSpace(dir.real, size);
      const finalName = parts.at(-1);
      const old = await lstat(path.join(dir.real, finalName)).catch(() => undefined);
      if (ifMtime !== undefined && Math.floor(old?.mtimeMs ?? 0) !== ifMtime) throw new FilesError('CHANGED', 'The file was changed by someone else since you opened it.');

      const part = partName(dir.real, finalName);
      const file = await open(part, 'wx', 0o644);
      try {
        let written = 0;
        let acked = 0;
        try {
          for await (const chunk of stream) {
            ctx.check();
            if (written + chunk.length > size) throw new FilesError('BAD_REQUEST', 'More data arrived than expected.');
            await file.writeFile(chunk);
            written += chunk.length;
            ctx.progress(written, size, 'bytes');
            if (written - acked >= ACK_EVERY) { acked = written; await say({ written }); }
          }
          if (written !== size) throw new FilesError('INCOMPLETE', 'The connection ended before the whole file arrived.');
          await file.sync();
        } finally {
          await file.close();
        }
        ctx.check();
        const slot = await claim(dir.real, finalName, false, conflict);
        try {
          if (!slot.placeholder && old) await chmod(part, old.mode & 0o777).catch(() => undefined);
          await settle(part, slot, false);
        } catch (err) {
          await unclaim(slot, false);
          throw err;
        }
        if (Number.isFinite(mtime) && mtime > 0) await utimes(slot.real, new Date(), new Date(mtime)).catch(() => undefined);
        const now = await stat(slot.real);
        const as = slot.name !== finalName ? ` as "${slot.name}"` : '';
        return {
          message: `${slot.placeholder ? `Saved "${finalName}" to ${place(dir.vpath)}${as}` : `Updated "${finalName}" in ${place(dir.vpath)}`}.`,
          path: joinV(dir.vpath, slot.name),
          result: { size, mtime: Math.floor(now.mtimeMs) },
          changed: [base.vpath, dir.vpath],
        };
      } catch (err) {
        await rm(part, { force: true });
        throw err;
      }
    });
    // Cancelling must also wake a loop that is waiting for the next chunk.
    job.abort.signal.addEventListener('abort', () => stream.abort('Cancelled.'));
    const view = await job.finished;
    if (view.state === 'done') { await say({ job: view }); stream.end(); }
    else stream.abort(view.message);
  }

  /**
   * Pi -> phone. meta: { paths, preview? }. First a JSON line { name, size, exact, job },
   * then the bytes. One file is sent as it is; several items or a folder as a ZIP.
   */
  async download(stream, meta = {}) {
    let list;
    try { list = pathList(meta?.paths); } catch (err) { stream.abort(err.message); return; }
    const send = async (ctx) => {
      const say = (o) => stream.write(Buffer.from(`${JSON.stringify({ ...o, job: ctx.id })}\n`));
      let done = 0;
      const pump = async (source, total) => {
        for await (const chunk of source) {
          ctx.check();
          await stream.write(chunk);
          done += chunk.length;
          ctx.progress(done, total, 'bytes');
        }
      };
      const items = [];
      for (const p of list) {
        const at = await this.vfs.locate(p);
        items.push({ at, info: await stat(at.real) });
      }
      const [first] = items;
      if (items.length === 1 && !first.info.isDirectory()) {
        if (!first.info.isFile()) throw new FilesError('BAD_REQUEST', 'This is not a regular file.');
        const { size } = first.info;
        const name = baseOf(first.at.vpath);
        await say({ name, size, exact: true, mtime: Math.floor(first.info.mtimeMs) });
        if (size > 0) await pump(createReadStream(first.at.real, { end: size - 1, signal: ctx.signal }), size);
        if (done !== size) throw new FilesError('CHANGED', 'The file changed while it was being sent. Try again.');
        return { message: `Sent "${name}".`, path: first.at.vpath };
      }

      const entries = [];
      const used = new Set();
      let bytes = 0;
      let skipped = 0;
      const add = (name, real, info) => {
        if (info.isFile()) { bytes += info.size; entries.push({ name, real, mtime: info.mtimeMs }); }
        else if (info.isDirectory()) entries.push({ name: `${name}/`, mtime: info.mtimeMs });
        else skipped++;
        if (bytes > ZIP_MAX_BYTES || entries.length > ZIP_MAX_ENTRIES) throw new FilesError('TOO_LARGE', 'This is too much for one ZIP file (4 GB or 65,000 files). Send it in parts.');
      };
      for (const { at, info } of items) {
        let top = baseOf(at.vpath);
        for (let n = 1; used.has(top); n++) top = numbered(baseOf(at.vpath), n, info.isDirectory());
        used.add(top);
        add(top, at.real, info);
        if (!info.isDirectory()) continue;
        for await (const { real } of this.vfs.walk(at.real, at.root, () => { skipped++; })) {
          ctx.check();
          add(`${top}/${path.relative(at.real, real).split(path.sep).join('/')}`, real, await lstat(real));
        }
      }
      const name = `${items.length === 1 ? baseOf(first.at.vpath) : 'PiFi files'}.zip`;
      await say({ name, size: bytes, exact: false });
      await pump(zip(entries, ctx.signal), Math.max(bytes, 1));
      return { message: `Sent ${describe(list)} as "${name}".${skipped ? ` Left out ${count(skipped, 'link or protected file')}.` : ''}` };
    };

    if (meta.preview === true) {
      // Looking at a file isn't an operation worth a line in the activity list.
      const abort = new AbortController();
      try {
        await send({ signal: abort.signal, check: () => undefined, progress: () => undefined });
        stream.end();
      } catch (err) {
        stream.abort(explain(err).message);
      }
      return;
    }
    const job = this.jobs.start('send', `Download ${describe(list)}`, send);
    job.abort.signal.addEventListener('abort', () => stream.abort('Cancelled.'));
    const view = await job.finished;
    if (view.state === 'done') stream.end();
    else stream.abort(view.message);
  }
}

/** Linux counts reclaimable cache as available; os.freemem() doesn't. */
async function availableMemory() {
  const text = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = /^MemAvailable:\s+(\d+)/m.exec(text)?.[1];
  return kb ? Number(kb) * 1024 : os.freemem();
}
