/**
 * Paths. The phone only ever sees virtual paths such as "/Storage/Photos/a.jpg":
 * the first part names a configured root, the rest is a path inside it. This file
 * is the ONLY place where those become real paths, and it enforces that
 *   - nothing escapes its root, not with ".." and not through a symbolic link
 *   - PiFi's own folder (identity key, admin token, paired phones), kernel folders
 *     and SSH/GPG key folders can't be reached through any root
 *   - read-only roots stay read-only
 */
import { lstat, mkdir, readdir, realpath, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { FilesError } from './errors.js';

export const TRASH_DIR = '.pifi-trash';
const SYSTEM_DIRS = ['/proc', '/sys', '/dev', '/run'];
const SECRET_NAMES = new Set(['.ssh', '.gnupg']);

/** True when `child` is `parent` or lies below it. */
export function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export function checkName(name) {
  if (typeof name !== 'string' || name.trim() === '') throw new FilesError('BAD_NAME', 'Enter a name.');
  if (name === '.' || name === '..' || name === TRASH_DIR) throw new FilesError('BAD_NAME', `"${name}" can't be used as a name.`);
  // eslint-disable-next-line no-control-regex
  if (/[/\\\x00-\x1f]/.test(name)) throw new FilesError('BAD_NAME', "Names can't contain slashes or control characters.");
  if (Buffer.byteLength(name) > 240) throw new FilesError('BAD_NAME', 'That name is too long.');
  return name;
}

/** "Storage=@data;Disk=/:ro" -> [{ name, dir, writable }] */
export function parseRoots(spec, dataDir) {
  const roots = [];
  for (const part of spec.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    const name = part.slice(0, eq).trim();
    let dir = part.slice(eq + 1).trim();
    const readOnly = dir.endsWith(':ro');
    if (readOnly) dir = dir.slice(0, -3);
    if (eq < 1 || !dir || /[/\\]/.test(name) || name.startsWith('.')) throw new Error(`FILES_ROOTS: can't read "${part}" (expected Name=/path or Name=/path:ro)`);
    if (dir !== '@data' && !path.isAbsolute(dir)) throw new Error(`FILES_ROOTS: "${dir}" must be an absolute path`);
    if (roots.some((r) => r.name === name)) throw new Error(`FILES_ROOTS: "${name}" is listed twice`);
    roots.push({ name, dir: dir === '@data' ? path.join(dataDir, 'storage') : path.resolve(dir), managed: dir === '@data', writable: !readOnly });
  }
  if (roots.length === 0) throw new Error('FILES_ROOTS is empty');
  return roots;
}

const join = (...parts) => parts.join('/').replace(/\/+/g, '/');
export const parentOf = (vpath) => vpath.slice(0, vpath.lastIndexOf('/')) || '/';
export const baseOf = (vpath) => vpath.slice(vpath.lastIndexOf('/') + 1);

export class Vfs {
  constructor({ dataDir, roots }) {
    this.dataDir = path.resolve(dataDir);
    this.roots = parseRoots(roots, this.dataDir);
    // PIFI_DATA_DIR is <PIFI_HOME>/app-data/<app>
    const up = path.dirname(this.dataDir);
    this.home = path.basename(up) === 'app-data' ? path.dirname(up) : this.dataDir;
  }

  async init() {
    this.home = await realpath(this.home);
    for (const root of this.roots) {
      if (root.managed) await mkdir(root.dir, { recursive: true, mode: 0o700 });
      await this.mount(root);
    }
  }

  /** Resolve a root's real folder. A USB disk may appear or disappear while we run. */
  async mount(root) {
    try {
      const real = await realpath(root.dir);
      root.real = (await stat(real)).isDirectory() ? real : undefined;
    } catch {
      root.real = undefined;
    }
    return root.real;
  }

  blocked(real, root) {
    if (isInside(this.home, real) && !root.managed) return true;
    if (SYSTEM_DIRS.some((d) => isInside(d, real))) return true;
    return path.relative(root.real, real).split(path.sep).some((s) => SECRET_NAMES.has(s) || s === TRASH_DIR);
  }

  check(real, root) {
    if (!isInside(root.real, real)) throw new FilesError('FORBIDDEN', `This link points outside ${root.name}.`);
    if (this.blocked(real, root)) throw new FilesError('FORBIDDEN', 'This location is protected.');
  }

  /** Split and normalise a virtual path. No disk access. */
  parse(vpath) {
    if (typeof vpath !== 'string' || vpath.length > 4096 || vpath.includes('\0')) throw new FilesError('BAD_PATH', 'That path is not valid.');
    const parts = vpath.split('/').filter((s) => s !== '' && s !== '.');
    if (parts.includes('..')) throw new FilesError('BAD_PATH', 'Paths can\'t contain "..".');
    return parts;
  }

  /**
   * Virtual path -> { root, vpath, real, isRoot }.
   * With `follow`, a link at the end is resolved (to read its target); without it,
   * the entry itself is meant (to delete, rename or move the link).
   */
  async locate(vpath, { follow = true, write = false } = {}) {
    const parts = this.parse(vpath);
    if (parts.length === 0) throw new FilesError('BAD_PATH', 'Choose a storage location first.');
    const root = this.roots.find((r) => r.name === parts[0]);
    if (!root) throw new FilesError('NOT_FOUND', `There is no storage location called "${parts[0]}".`);
    if (!(await this.mount(root))) throw new FilesError('NOT_FOUND', `${root.name} is not connected.`);
    if (write && !root.writable) throw new FilesError('READ_ONLY', `${root.name} is read-only.`);
    const clean = `/${parts.join('/')}`;
    if (parts.length === 1) return { root, vpath: clean, real: root.real, isRoot: true };
    const parent = await realpath(path.join(root.real, ...parts.slice(1, -1)));
    this.check(parent, root);
    let real = path.join(parent, parts.at(-1));
    this.check(real, root);
    if (follow) {
      real = await realpath(real);
      this.check(real, root);
    } else {
      await lstat(real); // must exist
    }
    return { root, vpath: clean, real, isRoot: false };
  }

  /** Follow a link found while listing; throws unless its target may be seen. */
  async locateReal(link, root) {
    const real = await realpath(link);
    this.check(real, root);
    return real;
  }

  async locateDir(vpath, opts) {
    const at = await this.locate(vpath, opts);
    if (!(await stat(at.real)).isDirectory()) throw new FilesError('BAD_REQUEST', `"${baseOf(at.vpath)}" is not a folder.`);
    return at;
  }

  /** An existing entry that is about to be moved or deleted. */
  async locateForRemoval(vpath) {
    const at = await this.locate(vpath, { follow: false, write: true });
    if (at.isRoot) throw new FilesError('FORBIDDEN', `${at.root.name} is a storage location and can't be moved or deleted.`);
    if ([this.home, ...SYSTEM_DIRS].some((d) => isInside(at.real, d))) throw new FilesError('FORBIDDEN', 'This folder contains protected system files.');
    return at;
  }

  /** Like `mkdir -p`, checking every step. */
  async ensureDir(vpath) {
    const parts = this.parse(vpath);
    let at = await this.locateDir(`/${parts[0] ?? ''}`, { write: true });
    for (const name of parts.slice(1)) {
      await mkdir(path.join(at.real, checkName(name))).catch((e) => { if (e.code !== 'EEXIST') throw e; });
      at = await this.locateDir(join(at.vpath, name), { write: true });
    }
    return at;
  }

  /** Everything below a real folder, parents first. Links are reported, never followed. */
  async *walk(dir, root, onSkip) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (!onSkip) throw err;
      onSkip(dir);
      return;
    }
    for (const entry of entries) {
      const real = path.join(dir, entry.name);
      if (this.blocked(real, root)) { onSkip?.(real); continue; }
      yield { real, entry };
      if (entry.isDirectory()) yield* this.walk(real, root, onSkip);
    }
  }

  async space(real) {
    try {
      const s = await statfs(real);
      return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    } catch {
      return undefined; // not every file system can say
    }
  }

  async requireSpace(real, bytes) {
    const space = await this.space(real);
    if (space && space.free < bytes) throw new FilesError('NO_SPACE', 'There is not enough free space on the disk.');
  }
}

export const joinV = join;
