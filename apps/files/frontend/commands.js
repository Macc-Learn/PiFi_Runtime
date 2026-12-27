/** The command line inside the Files page. Same operations as the buttons, typed. */
import { formatBytes, formatDate, sizeText } from './kinds.js';
import { say } from './api.js';

/** Split like a shell: spaces separate, quotes and backslashes keep them. */
export function tokenize(line) {
  const out = [];
  let cur = '';
  let has = false;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = '';
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; has = true; }
    else if (c === '\\' && i + 1 < line.length) { cur += line[++i]; has = true; }
    else if (/\s/.test(c)) { if (has || cur) out.push(cur); cur = ''; has = false; }
    else cur += c;
  }
  if (quote) throw new Error(`Missing closing ${quote}`);
  if (has || cur) out.push(cur);
  return out;
}

/** "../x" typed while in "/Storage/Docs" -> "/Storage/x" */
export function resolvePath(cwd, typed = '') {
  const parts = typed.startsWith('/') ? [] : cwd.split('/').filter(Boolean);
  for (const p of typed.split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return `/${parts.join('/')}`;
}

export const COMMANDS = {
  ls: ['ls [folder]', 'List a folder'],
  cd: ['cd <folder>', 'Go to a folder'],
  pwd: ['pwd', 'Show the current folder'],
  tree: ['tree [folder]', 'List folders inside folders'],
  find: ['find <text> [folder]', 'Search by name'],
  stat: ['stat <item>', 'Details of an item'],
  cat: ['cat <file>', 'Show a text file'],
  mkdir: ['mkdir <folder>', 'Make a folder'],
  touch: ['touch <file>', 'Make an empty file'],
  write: ['write <file> <text>', 'Make a file with text in it'],
  cp: ['cp <item…> <target>', 'Copy'],
  mv: ['mv <item…> <target>', 'Move or rename'],
  rm: ['rm [-f] <item…>', 'Move to the trash; -f deletes for good'],
  get: ['get <item…>', 'Download to this device'],
  put: ['put [folder]', 'Upload from this device'],
  trash: ['trash', 'Show the trash'],
  restore: ['restore <number>', 'Restore an item listed by trash'],
  df: ['df', 'Free space on each storage'],
  du: ['du [folder]', 'Size of a folder'],
  free: ['free', "The Pi's memory"],
  jobs: ['jobs', 'Recent operations'],
  cancel: ['cancel <number>', 'Stop an operation listed by jobs'],
  clear: ['clear', 'Clear this screen'],
  help: ['help', 'This list'],
};

/**
 * env: { api, cwd(), navigate(path), download(paths), pickUpload(dir), notify({ text, tone }), print(out), clear() }
 * `print` takes { text, tone? }, { entries, base } or { rows: [[a, b]] }.
 */
export function createCommands(env) {
  const { api, print } = env;
  let trash = [];
  const at = (p) => resolvePath(env.cwd(), p);
  const need = (args, n, name) => { if (args.length < n) throw new Error(`Usage: ${COMMANDS[name][0]}`); };
  const report = (job) => {
    const out = { text: job.message, tone: job.state === 'done' ? 'ok' : 'bad' };
    print(out);
    env.notify(out);
  };
  const run = async (op, payload) => report(await api.run(op, payload));

  async function transfer(op, args) {
    const paths = args.slice(0, -1).map(at);
    const target = at(args.at(-1));
    const isDir = await api.request('stat', { path: target }).then((s) => s.type === 'dir', (e) => { if (e.code === 'NOT_FOUND') return false; throw e; });
    if (isDir) return run(op, { paths, to: target });
    if (paths.length > 1) throw new Error(`${target} is not a folder.`);
    const cut = target.lastIndexOf('/');
    return run(op, { paths, to: target.slice(0, cut) || '/', as: target.slice(cut + 1), conflict: 'fail' });
  }

  const run1 = {
    help: () => print({ rows: Object.values(COMMANDS) }),
    clear: () => env.clear(),
    pwd: () => print({ text: env.cwd() }),
    async ls([dir]) {
      const { path, entries } = await api.list(at(dir), {}, 1000);
      if (entries.length === 0) return print({ text: 'This folder is empty.' });
      return print({ entries, base: path });
    },
    async cd([dir]) {
      const path = at(dir ?? '/');
      await api.request('list', { path });
      env.navigate(path);
      print({ text: path });
    },
    async tree([dir]) {
      const lines = [];
      const visit = async (path, indent) => {
        const { entries } = await api.list(path, {}, 200);
        for (const [i, e] of entries.entries()) {
          if (lines.length >= 300) return;
          const last = i === entries.length - 1;
          lines.push(`${indent}${last ? '└─' : '├─'} ${e.name}${e.type === 'dir' ? '/' : ''}`);
          if (e.type === 'dir' && !e.link && indent.length < 9) await visit(resolvePath(path, e.name), `${indent}${last ? '   ' : '│  '}`);
        }
      };
      const top = at(dir);
      if (top === '/') throw new Error('Go into a storage location first, for example: cd /Storage');
      await visit(top, '');
      print({ text: [top, ...lines, ...(lines.length >= 300 ? ['… more not shown'] : [])].join('\n') });
    },
    async find(args) {
      need(args, 1, 'find');
      const path = at(args[1]);
      if (path === '/') throw new Error('Go into a storage location first, for example: cd /Storage');
      const { entries, complete } = await api.request('search', { path, query: args[0] });
      if (entries.length) print({ entries, base: '' });
      print({ text: `${entries.length} found${complete ? '' : ' so far; search inside a smaller folder for more'}.` });
    },
    async stat(args) {
      need(args, 1, 'stat');
      const s = await api.request('stat', { path: at(args[0]) });
      print({ rows: [['Path', s.path], ['Size', `${formatBytes(s.size)} (${s.size} bytes)`], ['Modified', new Date(s.mtime).toLocaleString()], ['Permissions', s.mode]] });
    },
    async cat(args) {
      need(args, 1, 'cat');
      const { blob } = await api.download([at(args[0])], { preview: true, max: 64 * 1024 });
      const bytes = await blob.arrayBuffer();
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('This is not a text file.'); }
      print({ text: text || '(empty file)' });
    },
    mkdir: (a) => { need(a, 1, 'mkdir'); return run('mkdir', { path: at(a[0]) }); },
    touch: (a) => { need(a, 1, 'touch'); return run('create', { path: at(a[0]) }); },
    write: (a) => { need(a, 2, 'write'); return run('create', { path: at(a[0]), content: `${a.slice(1).join(' ')}\n` }); },
    cp: (a) => { need(a, 2, 'cp'); return transfer('copy', a); },
    mv: (a) => { need(a, 2, 'mv'); return transfer('move', a); },
    rm(args) {
      const flags = args.filter((a) => /^-[rf]+$/.test(a)).join('');
      const items = args.filter((a) => !/^-[rf]+$/.test(a));
      need(items, 1, 'rm');
      return run('delete', { paths: items.map(at), permanent: flags.includes('f') });
    },
    async get(args) {
      need(args, 1, 'get');
      print({ text: 'Downloading…' });
      const { name, bytes } = await env.download(args.map(at));
      print({ text: `Downloaded "${name}" (${formatBytes(bytes)}).`, tone: 'ok' });
    },
    put([dir]) {
      env.pickUpload(at(dir));
      print({ text: `Choose files to upload to ${at(dir)}. Progress shows in the status bar.` });
    },
    async trash() {
      ({ items: trash } = await api.request('trash.list'));
      if (trash.length === 0) return print({ text: 'The trash is empty.' });
      return print({ rows: trash.map((t, i) => [String(i + 1), `${t.path}  ·  deleted ${formatDate(t.deletedAt)}`]) });
    },
    restore([n]) {
      const item = trash[Number(n) - 1];
      if (!item) throw new Error('Run trash first, then restore with a number from that list.');
      return run('trash.restore', { ids: [item.id] });
    },
    async df() {
      const { roots } = await api.request('info');
      print({ rows: roots.map((r) => [r.name, !r.connected ? 'not connected' : `${r.space ? `${formatBytes(r.space.free)} free of ${formatBytes(r.space.total)}` : 'size unknown'}${r.writable ? '' : ', read-only'}`]) });
    },
    async du([dir]) {
      const job = await api.run('measure', { path: at(dir) });
      if (job.state !== 'done') return report(job);
      return print({ text: sizeText(job.result), tone: 'ok' });
    },
    async free() {
      const { memory } = await api.request('info');
      print({ text: `${formatBytes(memory.free)} of memory available of ${formatBytes(memory.total)}` });
    },
    async jobs() {
      await api.loadJobs();
      const jobs = [...api.jobs.values()].slice(0, 20);
      if (jobs.length === 0) return print({ text: 'Nothing has happened yet.' });
      return print({ rows: jobs.map((j) => [String(j.id), `${j.state}: ${j.message ?? j.title}`]) });
    },
    async cancel(args) {
      need(args, 1, 'cancel');
      await api.request('jobs.cancel', { id: Number(args[0]) });
      print({ text: `Asked operation ${args[0]} to stop.` });
    },
  };

  return async (line) => {
    try {
      const [name, ...args] = tokenize(line);
      if (!name) return;
      if (!Object.hasOwn(run1, name)) throw new Error(`Unknown command "${name}". Type help for the list.`);
      await run1[name](args);
    } catch (err) {
      print({ text: say(err), tone: 'bad' });
    }
  };
}
