import { render } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { connect } from '@pifi/client';
import { Api, saveBlob, say } from './api.js';
import { createCommands, resolvePath } from './commands.js';
import { FileIcon, Glyph } from './icons.jsx';
import { formatBytes, formatDate, kindLabel, sizeText, viewerFor } from './kinds.js';

const PAGE = 300; // rows drawn at once
const SORTS = [['name', 'Name'], ['mtime', 'Date'], ['size', 'Size'], ['type', 'Type']];
const items = (n) => `${n} item${n === 1 ? '' : 's'}`;
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';

// ---- small pieces ----------------------------------------------------------

const IconButton = ({ icon, label, ...rest }) => <button type="button" class="ib" aria-label={label} title={label} {...rest}><Glyph name={icon} /></button>;
const Spinner = () => <span class="spin" aria-hidden="true" />;

function Modal({ title, onClose, wide, children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} class={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div class="sheet">
        <header><h2>{title}</h2><IconButton icon="close" label="Close" onClick={onClose} /></header>
        {children}
      </div>
    </dialog>
  );
}

/** One text field. `submit` returns an error message to keep the dialog open. */
function AskName({ title, label, value = '', action, text, onClose, submit }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef(null);
  useEffect(() => {
    input.current.focus();
    const dot = value.lastIndexOf('.');
    input.current.setSelectionRange(0, dot > 0 ? dot : value.length); // keep the extension
  }, []);
  const go = async (e) => {
    e.preventDefault();
    setBusy(true);
    const problem = await submit(new FormData(e.currentTarget));
    if (problem) { setError(problem); setBusy(false); } else onClose();
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={go}>
        <label for="ask-name">{label}</label>
        <input id="ask-name" ref={input} name="name" type="text" defaultValue={value} autocomplete="off" autocapitalize="off" spellcheck={false} required />
        {text && <><label for="ask-text">Content (optional)</label><textarea id="ask-text" name="text" rows="6" /></>}
        {error && <p class="problem" role="alert">{error}</p>}
        <footer><button type="button" onClick={onClose}>Cancel</button><button class="primary" disabled={busy}>{busy && <Spinner />}{action}</button></footer>
      </form>
    </Modal>
  );
}

function PickFolder({ api, title, action, start, onClose, onPick, makeFolder }) {
  const [path, setPath] = useState(start);
  const [state, setState] = useState({ loading: true });
  const load = useCallback(() => {
    let live = true;
    setState({ loading: true });
    api.list(path).then((r) => { if (live) setState({ dirs: r.entries.filter((e) => e.type === 'dir'), writable: r.writable }); }, (e) => { if (live) setState({ error: say(e), dirs: [] }); });
    return () => { live = false; };
  }, [path]);
  useEffect(load, [load]);
  return (
    <Modal title={title} onClose={onClose}>
      <div class="picker-path"><IconButton icon="up" label="Up one folder" disabled={path === '/'} onClick={() => setPath(parentOf(path))} /><strong>{path === '/' ? 'All storage' : path.slice(1).replaceAll('/', ' / ')}</strong></div>
      <ul class="picker">
        {state.loading && <li class="quiet"><Spinner /> Loading…</li>}
        {state.error && <li class="problem">{state.error}</li>}
        {state.dirs?.map((d) => <li key={d.name}><button type="button" onClick={() => setPath(resolvePath(path, d.name))}><FileIcon entry={d} size={28} /><span>{d.name}</span><Glyph name="next" size={18} /></button></li>)}
        {state.dirs?.length === 0 && !state.error && <li class="quiet">No folders in here.</li>}
      </ul>
      {!state.loading && !state.writable && path !== '/' && <p class="quiet">This storage is read-only.</p>}
      <footer>
        <button type="button" disabled={!state.writable} onClick={() => makeFolder(path, (made) => setPath(made))}>New folder</button>
        <button type="button" class="primary" disabled={!state.writable} onClick={() => { onClose(); onPick(path); }}>{action}</button>
      </footer>
    </Modal>
  );
}

// ---- opening a file --------------------------------------------------------

function Viewer({ api, entry, path, writable, onClose, onDownload, setNotice }) {
  const viewer = viewerFor(entry);
  const [state, setState] = useState({ progress: 0 });
  const [draft, setDraft] = useState();
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!viewer) return undefined;
    if (entry.size > viewer.max) { setState({ error: `This file is ${formatBytes(entry.size)}, too large to show here.` }); return undefined; }
    let live = true;
    let url;
    api.download([path], { preview: true, mime: viewer.mime, max: viewer.max, onProgress: (got, all) => { if (live) setState((s) => (s.url || s.text !== undefined ? s : { progress: all ? got / all : 1 })); } }).then(async ({ blob, mtime }) => {
      if (!live) return;
      if (viewer.as !== 'text') { url = URL.createObjectURL(blob); setState({ url }); return; }
      try {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await blob.arrayBuffer());
        // A text box turns Windows line endings into plain ones; put them back when saving.
        if (live) setState({ text: text.replaceAll('\r\n', '\n'), crlf: text.includes('\r\n'), mtime });
      } catch { if (live) setState({ error: 'This does not look like a text file.' }); }
    }).catch((e) => { if (live) setState({ error: say(e) }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path]);

  const dirty = draft !== undefined && draft !== state.text;
  const close = () => { if (dirty && !asked) setAsked(true); else onClose(); };
  const save = async () => {
    setSaving(true);
    try {
      const text = state.crlf ? draft.replaceAll('\n', '\r\n') : draft;
      const file = new File([text], entry.name);
      const job = await api.upload(file, { dir: parentOf(path), name: entry.name, mtime: undefined, conflict: 'replace', ifMtime: state.mtime });
      setState((s) => ({ ...s, text: draft, mtime: job.result.mtime, problem: undefined }));
      setNotice({ text: job.message, tone: 'ok' });
    } catch (e) { setState((s) => ({ ...s, problem: say(e) })); }
    setSaving(false);
  };
  const fail = () => setState({ error: "This device can't show this file." });
  return (
    <Modal title={entry.name} wide onClose={close}>
      <div class={`viewer ${viewer?.as ?? ''}`}>
        {!viewer && <div class="blank"><FileIcon entry={entry} size={88} /><p>{kindLabel(entry)}, {formatBytes(entry.size)}. There is no preview for this type.</p></div>}
        {viewer && state.error && <div class="blank"><FileIcon entry={entry} size={88} /><p>{state.error}</p></div>}
        {viewer && state.progress !== undefined && <div class="blank" role="status"><Spinner /><p>Loading {Math.round(state.progress * 100)}%</p><Bar value={state.progress} /></div>}
        {state.url && viewer.as === 'image' && <img src={state.url} alt={entry.name} onError={fail} />}
        {state.url && viewer.as === 'video' && <video src={state.url} controls playsinline onError={fail} />}
        {state.url && viewer.as === 'audio' && <div class="blank"><FileIcon entry={entry} size={88} /><audio src={state.url} controls onError={fail} /></div>}
        {state.text !== undefined && <textarea aria-label={`Text of ${entry.name}`} readOnly={!writable} spellcheck={false} defaultValue={state.text} onInput={(e) => setDraft(e.currentTarget.value)} />}
      </div>
      {state.problem && <p class="problem" role="alert">{state.problem}</p>}
      {asked && dirty && <p class="problem" role="alert">You have unsaved changes. Close again to discard them.</p>}
      <footer>
        <button type="button" onClick={onDownload}><Glyph name="download" size={18} />Download</button>
        {state.text !== undefined && writable && <button type="button" class="primary" disabled={!dirty || saving} onClick={save}>{saving && <Spinner />}Save</button>}
      </footer>
    </Modal>
  );
}

function Details({ api, path, entry, onClose }) {
  const [info, setInfo] = useState();
  const [size, setSize] = useState();
  const [error, setError] = useState('');
  useEffect(() => {
    api.request('stat', { path }).then(setInfo, (e) => setError(say(e)));
    if (entry.type === 'dir') api.run('measure', { path }).then((j) => setSize(j.state === 'done' ? sizeText(j.result) : j.message), (e) => setSize(say(e)));
  }, []);
  return (
    <Modal title="Details" onClose={onClose}>
      <div class="about"><FileIcon entry={entry} size={56} /><strong>{entry.name}</strong></div>
      {error && <p class="problem">{error}</p>}
      <dl>
        <dt>Type</dt><dd>{kindLabel(entry)}{entry.link ? ' (link)' : ''}</dd>
        <dt>Size</dt><dd>{entry.type === 'dir' ? size ?? <><Spinner /> Counting…</> : `${formatBytes(entry.size)} (${entry.size.toLocaleString()} bytes)`}</dd>
        <dt>Modified</dt><dd>{new Date(entry.mtime).toLocaleString()}</dd>
        <dt>Location</dt><dd>{parentOf(path).slice(1)}</dd>
        {info && <><dt>Permissions</dt><dd>{info.mode}</dd></>}
      </dl>
    </Modal>
  );
}

// ---- status, activity, commands -------------------------------------------

const Bar = ({ value }) => <span class={`bar ${value === undefined ? 'unknown' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === undefined ? undefined : Math.round(value * 100)}><i style={{ width: `${Math.min(1, value ?? 0.35) * 100}%` }} /></span>;
const share = (j) => (j.total > 0 ? j.done / j.total : undefined);
function amount(j) {
  if (!j.total) return j.done ? `${j.done} so far` : 'Starting…';
  return j.unit === 'bytes' ? `${formatBytes(j.done)} of ${formatBytes(j.total)}` : `${j.done} of ${j.total}`;
}
const JOB_ICON = { send: 'download', receive: 'upload', mkdir: 'folder', create: 'file', rename: 'rename', move: 'move', copy: 'copy', delete: 'trash', empty: 'trash', restore: 'restore', measure: 'info' };

function Activity({ api, jobs, setNotice }) {
  const cancel = (id) => api.request('jobs.cancel', { id }).catch((e) => setNotice({ text: say(e), tone: 'bad' }));
  if (jobs.length === 0) return <p class="empty">Uploads, downloads and changes will be listed here.</p>;
  return (
    <>
      <ul class="jobs">
        {jobs.map((j) => (
          <li key={j.id} class={j.state}>
            <span class="jicon"><Glyph name={j.state === 'failed' ? 'alert' : JOB_ICON[j.kind] ?? 'info'} size={20} /></span>
            <div>
              <p>{j.state === 'running' ? j.title : j.state === 'done' ? j.message : `${j.title}: ${j.message}`}</p>
              {j.state === 'running' ? <><Bar value={share(j)} /><small>{amount(j)}</small></> : <small>{{ done: 'Done', failed: 'Failed', cancelled: 'Cancelled' }[j.state]}, {formatDate(j.endedAt)}</small>}
            </div>
            {j.state === 'running' && <IconButton icon="stop" label={`Cancel: ${j.title}`} onClick={() => cancel(j.id)} />}
          </li>
        ))}
      </ul>
      <button type="button" class="link" onClick={() => api.loadJobs('jobs.clear').catch((e) => setNotice({ text: say(e), tone: 'bad' }))}>Clear finished</button>
    </>
  );
}

function Terminal({ env, cwd }) {
  const [lines, setLines] = useState([{ text: 'Type help to see every command.' }]);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const past = useRef({ list: [], at: 0 });
  const end = useRef(null);
  const input = useRef(null);
  const latest = useRef(env);
  latest.current = { ...env, cwd: () => cwd };
  const exec = useMemo(() => createCommands({
    api: env.api,
    cwd: () => latest.current.cwd(),
    navigate: (p) => latest.current.navigate(p),
    download: (p) => latest.current.download(p),
    pickUpload: (p) => latest.current.pickUpload(p),
    notify: (n) => latest.current.notify(n),
    clear: () => setLines([]),
    print: (out) => setLines((l) => [...l, out].slice(-300)),
  }), []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [lines, busy]);
  const submit = async (e) => {
    e.preventDefault();
    const line = value.trim();
    if (!line || busy) return;
    past.current.list.push(line);
    past.current.at = past.current.list.length;
    setLines((l) => [...l, { prompt: cwd, text: line }]);
    setValue('');
    setBusy(true);
    await exec(line);
    setBusy(false);
    input.current?.focus();
  };
  const recall = (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const { list } = past.current;
    past.current.at = Math.max(0, Math.min(list.length, past.current.at + step));
    setValue(list[past.current.at] ?? '');
  };
  return (
    <div class="term">
      <div class="out" role="log">
        {lines.map((l, i) => {
          if (l.entries) return <ul key={i} class="ls">{l.entries.map((e) => <li key={e.path ?? e.name}><FileIcon entry={e} size={20} /><span>{e.path ?? e.name}</span><small>{e.type === 'file' ? formatBytes(e.size) : ''}</small></li>)}</ul>;
          if (l.rows) return <dl key={i}>{l.rows.map(([a, b]) => <><dt>{a}</dt><dd>{b}</dd></>)}</dl>;
          return <pre key={i} class={l.prompt ? 'typed' : l.tone}>{l.prompt && <b>{l.prompt} $ </b>}{l.text}</pre>;
        })}
        {busy && <p role="status"><Spinner /> Working…</p>}
        <span ref={end} />
      </div>
      <form onSubmit={submit}>
        <label for="cmd">{cwd} $</label>
        <input id="cmd" ref={input} type="text" value={value} onInput={(e) => setValue(e.currentTarget.value)} onKeyDown={recall} placeholder="ls" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false} enterkeyhint="go" />
        <button disabled={busy}>Run</button>
      </form>
    </div>
  );
}

function StatusBar({ jobs, notice, queue, open, setOpen }) {
  const running = jobs.filter((j) => j.state === 'running');
  const [job] = running;
  const more = running.length - 1 + queue.waiting;
  return (
    <div class="status">
      <button type="button" class="now" aria-expanded={open === 'activity'} onClick={() => setOpen(open === 'activity' ? '' : 'activity')}>
        <span class={`sicon ${job ? 'busy' : notice.tone ?? ''}`}>{job || notice.tone === 'busy' ? <Spinner /> : <Glyph name={notice.tone === 'bad' ? 'alert' : 'check'} size={18} />}</span>
        <span class="stext" role="status" aria-live="polite">
          {job ? <><span>{job.title}{more > 0 ? ` and ${more} more` : ''}</span></> : <span>{notice.text}</span>}
        </span>
        {job && <><span class="samount">{amount(job)}</span><Bar value={share(job)} /></>}
      </button>
      <button type="button" class="tab" aria-label="Activity" title="Activity" aria-pressed={open === "activity"} onClick={() => setOpen(open === 'activity' ? '' : 'activity')}><Glyph name="activity" size={18} /><span>Activity</span></button>
      <button type="button" class="tab" aria-label="Commands" title="Commands" aria-pressed={open === "commands"} onClick={() => setOpen(open === 'commands' ? '' : 'commands')}><Glyph name="terminal" size={18} /><span>Commands</span></button>
    </div>
  );
}

// ---- storage ---------------------------------------------------------------

function Gauge({ root }) {
  if (!root.connected) return <small>Not connected</small>;
  if (!root.space) return <small>Size unknown</small>;
  const { total, free } = root.space;
  const used = total ? (total - free) / total : 0;
  return <><span class={`gauge ${used > 0.9 ? 'full' : ''}`}><i style={{ width: `${used * 100}%` }} /></span><small>{formatBytes(free)} free of {formatBytes(total)}{root.writable ? '' : ', read-only'}</small></>;
}

function Home({ info, go, openTrash }) {
  return (
    <div class="home">
      <ul>
        {info.roots.map((r) => <li key={r.name}><button type="button" disabled={!r.connected} onClick={() => go(r.path)}><FileIcon entry={{ root: true, name: r.name }} size={52} /><span><strong>{r.name}</strong><Gauge root={r} /></span></button></li>)}
      </ul>
      <ul class="extra">
        <li><button type="button" onClick={openTrash}><Glyph name="trash" /><span><strong>Trash</strong><small>{info.trashDays ? `Kept for ${info.trashDays} days` : 'Kept until you empty it'}</small></span></button></li>
        <li><div><Glyph name="activity" /><span><strong>Memory</strong><small>{formatBytes(info.memory.free)} available of {formatBytes(info.memory.total)}</small></span></div></li>
      </ul>
    </div>
  );
}

function Trash({ api, act, onClose, confirm }) {
  const [state, setState] = useState();
  const [error, setError] = useState('');
  const load = () => api.request('trash.list').then(setState, (e) => setError(say(e)));
  useEffect(() => { void load(); }, []);
  const then = (p) => p.then(load);
  return (
    <Modal title="Trash" onClose={onClose}>
      {error && <p class="problem">{error}</p>}
      {!state && !error && <p class="quiet"><Spinner /> Loading…</p>}
      {state?.items.length === 0 && <p class="empty">The trash is empty.</p>}
      <ul class="trash">
        {state?.items.map((t) => (
          <li key={t.id}><FileIcon entry={t} size={32} /><div><p>{t.name}</p><small>{parentOf(t.path).slice(1)}, deleted {formatDate(t.deletedAt)}</small></div>
            <IconButton icon="restore" label={`Restore ${t.name}`} onClick={() => then(act('Restoring…', 'trash.restore', { ids: [t.id] }))} />
          </li>
        ))}
      </ul>
      {state?.total > state?.items.length && <p class="quiet">Showing the latest {state.items.length} of {state.total}.</p>}
      {state?.items.length > 0 && <footer><button type="button" class="danger" onClick={() => confirm({ title: 'Empty the trash?', text: `${items(state.total)} will be deleted for good. This can't be undone.`, action: 'Delete for good', run: () => then(act('Emptying the trash…', 'trash.empty')) })}>Empty trash</button></footer>}
    </Modal>
  );
}

// ---- the app ---------------------------------------------------------------

function App({ api }) {
  const [path, setPath] = useState('/');
  const [info, setInfo] = useState();
  const [prefs, setPrefs] = useState({ view: 'list', sort: 'name', desc: false, hidden: false });
  const [dir, setDir] = useState({ entries: [], loading: true });
  const [find, setFind] = useState(); // undefined: closed; { text, busy?, result? }
  const [picked, setPicked] = useState(new Set());
  const [notice, setNotice] = useState({ text: 'Connected to your Pi.', tone: 'ok' });
  const [jobs, setJobs] = useState([]);
  const [queue, setQueue] = useState({ waiting: 0 });
  const [panel, setPanel] = useState('');
  const [dialogs, setDialogs] = useState([]); // stacked: a folder picker can ask for a new folder's name
  const [drag, setDrag] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const fileInput = useRef(null);
  const uploadTo = useRef('/');
  const uploads = useRef({ files: [], active: 0, ok: 0, bad: 0, last: undefined });
  const ticket = useRef(0);

  const openDialog = (make) => {
    const id = Math.random();
    const close = () => setDialogs((d) => d.filter((x) => x.id !== id));
    setDialogs((d) => [...d, { id, make: () => make(close) }]);
  };

  // --- loading ---
  const loadInfo = useCallback(() => api.request('info').then((i) => { setInfo(i); return i; }, (e) => { setNotice({ text: say(e), tone: 'bad' }); }), []);
  const load = useCallback(async (p, pr, quiet) => {
    const mine = ++ticket.current;
    if (p === '/') { setDir({ entries: [] }); await loadInfo(); return; }
    if (!quiet) { setDir({ entries: [], loading: true }); setNotice({ text: `Opening ${baseOf(p)}…`, tone: 'busy' }); }
    try {
      const r = await api.list(p, { sort: pr.sort, desc: pr.desc, hidden: pr.hidden });
      if (mine !== ticket.current) return;
      setDir({ entries: r.entries, writable: r.writable });
      if (!quiet) setNotice({ text: `${baseOf(p)}: ${items(r.total)}`, tone: 'ok' });
    } catch (e) {
      if (mine !== ticket.current) return;
      setDir({ entries: [], error: say(e) });
      if (!quiet) setNotice({ text: say(e), tone: 'bad' });
    }
  }, []);

  useEffect(() => { void loadInfo().then((i) => { if (i?.prefs) setPrefs(i.prefs); }); }, []);
  useEffect(() => { void load(path, prefs); }, [path, prefs.sort, prefs.desc, prefs.hidden]);
  useEffect(() => { setPicked(new Set()); setFind(undefined); setShown(PAGE); }, [path]);
  useEffect(() => api.onJobs(() => setJobs([...api.jobs.values()].sort((a, b) => b.id - a.id))), []);
  useEffect(() => {
    let timer;
    const off = api.onChanged((dirs) => {
      clearTimeout(timer); // many changes in a row: refresh once
      timer = setTimeout(() => { void loadInfo(); if (path !== '/' && (!dirs || dirs.includes(path))) void load(path, prefs, true); }, 250);
    });
    return () => { off(); clearTimeout(timer); };
  }, [path, prefs]);

  const changePrefs = (p) => { const next = { ...prefs, ...p }; setPrefs(next); api.request('prefs', next).catch(() => undefined); };

  // --- doing things ---
  /** Run an operation, show its status, resolve with an error message or ''. */
  const act = async (text, op, payload) => {
    setNotice({ text, tone: 'busy' });
    try {
      const job = await api.run(op, payload);
      const ok = job.state === 'done';
      setNotice({ text: job.message, tone: ok ? 'ok' : 'bad' });
      if (path !== '/') void load(path, prefs, true);
      return ok ? '' : job.message;
    } catch (e) {
      const text2 = e?.code === 'DISCONNECTED' || e?.code === 'TIMEOUT' ? `${say(e)} Check Activity to see whether it finished.` : say(e);
      setNotice({ text: text2, tone: 'bad' });
      return text2;
    }
  };

  const download = async (paths) => {
    const label = paths.length === 1 ? baseOf(paths[0]) : items(paths.length);
    setNotice({ text: `Preparing ${label}…`, tone: 'busy' });
    try {
      const { name, blob } = await api.download(paths);
      saveBlob(blob, name);
      setNotice({ text: `Downloaded "${name}" (${formatBytes(blob.size)}).`, tone: 'ok' });
      return { name, bytes: blob.size };
    } catch (e) {
      setNotice({ text: `Download of ${label} failed: ${say(e)}`, tone: 'bad' });
      throw e;
    }
  };
  const get = (paths) => { download(paths).catch(() => undefined); };

  const pump = () => {
    const q = uploads.current;
    while (q.active < 2 && q.files.length) {
      const { file, name, dir: to } = q.files.shift();
      q.active++;
      api.upload(file, { dir: to, name }).then((job) => { q.ok++; q.last = job.message; }, (e) => { q.bad++; q.error = `"${file.name}" was not uploaded: ${say(e)}`; }).finally(() => {
        q.active--;
        setQueue({ waiting: q.files.length });
        if (q.active || q.files.length) return pump();
        if (q.bad) setNotice({ text: q.bad + q.ok === 1 ? q.error : `Uploaded ${q.ok} of ${q.ok + q.bad} files. ${q.error}`, tone: 'bad' });
        else setNotice({ text: q.ok === 1 ? q.last : `Uploaded ${q.ok} files.`, tone: 'ok' });
        Object.assign(q, { ok: 0, bad: 0 });
        return undefined;
      });
    }
    setQueue({ waiting: q.files.length });
  };
  const upload = (list, to) => {
    if (!list.length) return;
    setNotice({ text: `Uploading ${list.length === 1 ? `"${list[0].name}"` : `${list.length} files`}…`, tone: 'busy' });
    uploads.current.files.push(...[...list].map((file) => ({ file, name: file.webkitRelativePath || file.name, dir: to })));
    pump();
  };
  const pickUpload = (to, folder = false) => {
    uploadTo.current = to;
    fileInput.current.toggleAttribute('webkitdirectory', folder);
    fileInput.current.click();
  };

  // --- dialogs ---
  const confirm = ({ title, text, action, run, other }) => openDialog((close) => (
    <Modal title={title} onClose={close}>
      <p>{text}</p>
      <footer>
        {other && <button type="button" class="danger" onClick={() => { close(); other.run(); }}>{other.action}</button>}
        <button type="button" class={other ? 'primary' : 'danger'} onClick={() => { close(); run(); }}>{action}</button>
      </footer>
    </Modal>
  ));
  const newFolder = (to = path, then) => openDialog((close) => <AskName title="New folder" label={`Name of the folder in ${to.slice(1)}`} action="Create" onClose={close} submit={async (f) => { const p = resolvePath('/', `${to}/${f.get('name')}`); const problem = f.get('name').includes('/') ? "Names can't contain slashes." : await act('Creating the folder…', 'mkdir', { path: p }); if (!problem) then?.(p); return problem; }} />);
  const newFile = () => openDialog((close) => <AskName title="New file" label={`Name of the file in ${path.slice(1)}`} value="note.txt" text action="Create" onClose={close} submit={(f) => (f.get('name').includes('/') ? "Names can't contain slashes." : act('Creating the file…', 'create', { path: `${path}/${f.get('name')}`, content: f.get('text') }))} />);
  const rename = (p) => openDialog((close) => <AskName title="Rename" label="New name" value={baseOf(p)} action="Rename" onClose={close} submit={(f) => (f.get('name') === baseOf(p) ? '' : act('Renaming…', 'rename', { path: p, name: f.get('name') }))} />);
  const transfer = (op, paths) => openDialog((close) => <PickFolder api={api} title={`${op === 'move' ? 'Move' : 'Copy'} ${paths.length === 1 ? `"${baseOf(paths[0])}"` : items(paths.length)}`} action={op === 'move' ? 'Move here' : 'Copy here'} start={parentOf(paths[0])} onClose={close} makeFolder={newFolder} onPick={(to) => { setPicked(new Set()); void act(op === 'move' ? 'Moving…' : 'Copying…', op, { paths, to }); }} />);
  const remove = (paths) => {
    const what = paths.length === 1 ? `"${baseOf(paths[0])}"` : items(paths.length);
    const go = (permanent) => { setPicked(new Set()); void act('Deleting…', 'delete', { paths, permanent }); };
    confirm({ title: `Delete ${what}?`, text: info?.trashDays ? `You can restore it from the trash for ${info.trashDays} days.` : 'You can restore it from the trash.', action: 'Move to trash', run: () => go(false), other: { action: 'Delete for good', run: () => go(true) } });
  };
  const openTrash = () => openDialog((close) => <Trash api={api} act={act} confirm={confirm} onClose={close} />);

  const canWrite = (p) => info?.roots.find((r) => r.name === p.split('/')[1])?.writable ?? false;
  const pathOf = (e) => e.path ?? `${path}/${e.name}`;
  const open = (e) => {
    const p = pathOf(e);
    if (e.type === 'dir') return setPath(p);
    return openDialog((close) => <Viewer api={api} entry={e} path={p} writable={canWrite(p)} setNotice={setNotice} onClose={close} onDownload={() => get([p])} />);
  };
  const menu = (e) => {
    const p = pathOf(e);
    const w = canWrite(p);
    const choices = [
      ['open', 'Open', () => open(e)], ['download', e.type === 'dir' ? 'Download as ZIP' : 'Download', () => get([p])],
      w && ['rename', 'Rename', () => rename(p)], w && ['move', 'Move to…', () => transfer('move', [p])], ['copy', 'Copy to…', () => transfer('copy', [p])],
      ['info', 'Details', () => openDialog((close) => <Details api={api} path={p} entry={e} onClose={close} />)], w && ['trash', 'Delete', () => remove([p])],
    ].filter(Boolean);
    openDialog((close) => (
      <Modal title={e.name} onClose={close}>
        <ul class="menu">{choices.map(([icon, label, run]) => <li key={label}><button type="button" class={icon === 'trash' ? 'danger' : ''} onClick={() => { close(); run(); }}><Glyph name={icon} />{label}</button></li>)}</ul>
      </Modal>
    ));
  };
  const addMenu = () => openDialog((close) => (
    <Modal title={`Add to ${baseOf(path)}`} onClose={close}>
      <ul class="menu">
        {[['upload', 'Upload files', () => pickUpload(path)], ['move', 'Upload a folder', () => pickUpload(path, true)], ['folder', 'New folder', () => newFolder()], ['file', 'New file', newFile]].map(([icon, label, run]) => <li key={label}><button type="button" onClick={() => { close(); run(); }}><Glyph name={icon} />{label}</button></li>)}
      </ul>
    </Modal>
  ));
  const viewMenu = () => openDialog((close) => (
    <Modal title="Sort and show" onClose={close}>
      <ul class="menu">
        {SORTS.map(([key, label]) => <li key={key}><button type="button" aria-pressed={prefs.sort === key} onClick={() => { close(); changePrefs(prefs.sort === key ? { desc: !prefs.desc } : { sort: key, desc: key === 'mtime' || key === 'size' }); }}><Glyph name={prefs.sort === key ? 'check' : 'sort'} />{label}{prefs.sort === key && <small>{prefs.desc ? 'Descending' : 'Ascending'}, tap to reverse</small>}</button></li>)}
        <li><button type="button" aria-pressed={prefs.hidden} onClick={() => { close(); changePrefs({ hidden: !prefs.hidden }); }}><Glyph name={prefs.hidden ? 'check' : 'open'} />Show hidden files</button></li>
      </ul>
    </Modal>
  ));

  const search = async (e) => {
    e.preventDefault();
    const text = find.text.trim();
    if (!text) return;
    setFind({ text, busy: true });
    setNotice({ text: `Searching for "${text}"…`, tone: 'busy' });
    try {
      const result = await api.request('search', { path, query: text, hidden: prefs.hidden });
      setFind((f) => f && { text: f.text, result });
      setNotice({ text: `${result.entries.length} found for "${text}"${result.complete ? '' : ' so far. Search inside a smaller folder for more'}.`, tone: 'ok' });
    } catch (err) {
      setFind((f) => f && { text: f.text });
      setNotice({ text: say(err), tone: 'bad' });
    }
  };

  // --- drawing ---
  const crumbs = path.split('/').filter(Boolean);
  const entries = find?.result ? find.result.entries : dir.entries;
  const loading = dir.loading || find?.busy;
  const writable = dir.writable && path !== '/';
  const toggle = (p) => setPicked((s) => { const n = new Set(s); if (!n.delete(p)) n.add(p); return n; });
  const chosen = [...picked];
  const drop = (e) => { e.preventDefault(); setDrag(false); if (writable) upload(e.dataTransfer.files, path); else setNotice({ text: 'Open a folder you can write to first.', tone: 'bad' }); };

  return (
    <div class={`app ${panel ? 'has-panel' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (!e.relatedTarget) setDrag(false); }} onDrop={drop}>
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => { upload([...e.currentTarget.files], uploadTo.current); e.currentTarget.value = ''; }} />
      <nav class="side" aria-label="Storage">
        <h1>Files</h1>
        {info?.roots.map((r) => <button type="button" key={r.name} disabled={!r.connected} aria-current={crumbs[0] === r.name ? 'true' : undefined} onClick={() => setPath(r.path)}><FileIcon entry={{ root: true, name: r.name }} size={30} /><span><strong>{r.name}</strong><Gauge root={r} /></span></button>)}
        <button type="button" onClick={openTrash}><Glyph name="trash" size={26} /><strong>Trash</strong></button>
      </nav>

      <main>
        {chosen.length > 0 ? (
          <div class="tools picked">
            <IconButton icon="close" label="Clear selection" onClick={() => setPicked(new Set())} />
            <strong>{chosen.length} selected</strong>
            <button type="button" class="link" onClick={() => setPicked(new Set(entries.map(pathOf)))}>All</button>
            <span class="gap" />
            <IconButton icon="download" label="Download" onClick={() => get(chosen)} />
            <IconButton icon="copy" label="Copy to" onClick={() => transfer('copy', chosen)} />
            {canWrite(path) && <><IconButton icon="move" label="Move to" onClick={() => transfer('move', chosen)} /><IconButton icon="trash" label="Delete" onClick={() => remove(chosen)} /></>}
          </div>
        ) : find ? (
          <form class="tools" onSubmit={search}>
            <IconButton icon="back" label="Close search" onClick={() => setFind(undefined)} />
            <input id="search" type="search" aria-label={`Search in ${baseOf(path)}`} placeholder={`Search in ${baseOf(path)}`} value={find.text} ref={(el) => { if (el && !el.dataset.on) { el.dataset.on = '1'; el.focus(); } }} onInput={(e) => setFind({ ...find, text: e.currentTarget.value })} />
            <button class="primary" disabled={find.busy}>Search</button>
          </form>
        ) : (
          <div class="tools">
            {path !== '/' && <IconButton icon="back" label="Up one folder" onClick={() => setPath(parentOf(path))} />}
            <nav class="crumbs" aria-label="Current folder" ref={(el) => { if (el) el.scrollLeft = el.scrollWidth; }}>
              <button type="button" onClick={() => setPath('/')} aria-current={path === '/' ? 'page' : undefined}>All storage</button>
              {crumbs.map((c, i) => <><span aria-hidden="true">/</span><button type="button" aria-current={i === crumbs.length - 1 ? 'page' : undefined} onClick={() => setPath(`/${crumbs.slice(0, i + 1).join('/')}`)}>{c}</button></>)}
            </nav>
            {path !== '/' && <>
              <IconButton icon="search" label="Search" onClick={() => setFind({ text: '' })} />
              <IconButton icon="sort" label="Sort and show" onClick={viewMenu} />
              <IconButton icon={prefs.view === 'grid' ? 'list' : 'grid'} label={prefs.view === 'grid' ? 'Show as list' : 'Show as grid'} onClick={() => changePrefs({ view: prefs.view === 'grid' ? 'list' : 'grid' })} />
            </>}
          </div>
        )}
        {loading && <div class="loading"><Bar /></div>}

        <div class="body">
          {path === '/' ? (info ? <Home info={info} go={setPath} openTrash={openTrash} /> : <Skeleton />) : loading ? <Skeleton /> : dir.error ? (
            <div class="blank"><Glyph name="alert" size={44} /><p>{dir.error}</p><button type="button" onClick={() => load(path, prefs)}>Try again</button></div>
          ) : entries.length === 0 ? (
            <div class="blank"><FileIcon entry={{ type: 'dir', name: '' }} size={88} /><p>{find?.result ? `Nothing here is called "${find.text}".` : writable ? 'This folder is empty. Upload something, or drop files here.' : 'This folder is empty.'}</p></div>
          ) : (
            <>
              <ul class={`files ${prefs.view}`}>
                {entries.slice(0, shown).map((e) => {
                  const p = pathOf(e);
                  const on = picked.has(p);
                  return (
                    <li key={p} class={on ? 'on' : ''}>
                      <button type="button" class="pick" role="checkbox" aria-checked={on} aria-label={`Select ${e.name}`} onClick={() => toggle(p)}>{on ? <span class="tick"><Glyph name="check" size={20} /></span> : <FileIcon entry={e} size={prefs.view === 'grid' ? 64 : 38} />}</button>
                      <button type="button" class="open" onClick={() => (picked.size ? toggle(p) : open(e))}>
                        <span class="name">{e.name}</span>
                        <span class="size">{e.type === 'file' ? formatBytes(e.size) : kindLabel(e)}</span>
                        <span class="date">{find?.result ? parentOf(p).slice(1) : formatDate(e.mtime)}</span>
                      </button>
                      <IconButton icon="more" label={`Actions for ${e.name}`} onClick={() => menu(e)} />
                    </li>
                  );
                })}
              </ul>
              {entries.length > shown && <button type="button" class="more" onClick={() => setShown(shown + PAGE)}>Show more ({entries.length - shown} left)</button>}
            </>
          )}
        </div>
        {writable && chosen.length === 0 && !find && <button type="button" class="add" onClick={addMenu}><Glyph name="plus" /><span>Add</span></button>}
      </main>

      <section class="dock">
        {panel && (
          <div class="panel">
            <header><h2>{panel === 'activity' ? 'Activity' : 'Commands'}</h2><IconButton icon="close" label="Close panel" onClick={() => setPanel('')} /></header>
            {panel === 'activity' ? <Activity api={api} jobs={jobs} setNotice={setNotice} /> : <Terminal cwd={path} env={{ api, navigate: setPath, download, pickUpload, notify: setNotice }} />}
          </div>
        )}
        <StatusBar jobs={jobs} notice={notice} queue={queue} open={panel} setOpen={setPanel} />
      </section>

      {drag && <div class="drop" aria-hidden="true"><Glyph name="upload" size={48} /><p>{writable ? `Drop to upload to ${baseOf(path)}` : "You can't upload here"}</p></div>}
      {dialogs.map((d) => <div key={d.id}>{d.make()}</div>)}
    </div>
  );
}

const Skeleton = () => <ul class="files list ghost" aria-label="Loading">{[70, 45, 60, 38, 52, 64].map((w) => <li key={w}><i /><b style={{ width: `${w}%` }} /></li>)}</ul>;

const root = document.getElementById('app');
connect().then((pifi) => {
  root.replaceChildren();
  render(<App api={new Api(pifi)} />, root);
}, (err) => { root.firstElementChild.textContent = err.message; });
