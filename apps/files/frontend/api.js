/** The page's side of the files protocol: requests, jobs, uploads and downloads. */
const WINDOW = 2 * 1024 * 1024; // bytes sent but not yet on the Pi's disk
const SLICE = 256 * 1024;

const WORDS = {
  DISCONNECTED: 'Not connected to your Pi.',
  TIMEOUT: 'Your Pi took too long to answer.',
  RATE_LIMITED: 'Too many requests at once. Try again in a moment.',
  APP_NOT_RUNNING: 'The Files app is not running on your Pi.',
  BUSY: 'Your Pi is busy with other transfers. Try again when one finishes.',
};
export const say = (err) => WORDS[err?.code] ?? String(err?.message ?? err).replace(/^stream aborted: /, '');

/** Splits the leading JSON lines off a byte stream. */
class Lines {
  constructor() { this.buf = new Uint8Array(0); }
  push(chunk) {
    const all = new Uint8Array(this.buf.length + chunk.length);
    all.set(this.buf); all.set(chunk, this.buf.length);
    this.buf = all;
  }
  next() {
    const nl = this.buf.indexOf(10);
    if (nl < 0) return undefined;
    const line = JSON.parse(new TextDecoder().decode(this.buf.subarray(0, nl)));
    this.buf = this.buf.slice(nl + 1);
    return line;
  }
}

export class Api {
  constructor(pifi) {
    this.pifi = pifi;
    this.jobs = new Map();
    this.jobCbs = new Set();
    this.changeCbs = new Set();
    let first = true;
    pifi.onStatus((s) => {
      if (s !== 'online') return;
      // A new connection has no subscription yet: ask again, and catch up on what was missed.
      this.off?.forEach((off) => off());
      this.off = [
        pifi.on('job', (j) => this.track(j)),
        pifi.on('changed', (d) => { for (const cb of this.changeCbs) cb(d?.dirs ?? []); }),
      ];
      this.loadJobs().then(() => { if (!first) for (const cb of this.changeCbs) cb(undefined); first = false; }, () => undefined);
    });
    // Events can be lost with a connection; never leave a job "running" for that reason.
    setInterval(() => { if ([...this.jobs.values()].some((j) => j.state === 'running')) this.loadJobs().catch(() => undefined); }, 3000);
  }

  request(op, payload) { return this.pifi.request(op, payload); }

  track(job) {
    const old = this.jobs.get(job.id);
    if (old && old.state !== 'running' && job.state === 'running') return; // a late event
    this.jobs.set(job.id, job);
    this.notify();
  }
  notify() { for (const cb of this.jobCbs) cb(); }
  onJobs(cb) { this.jobCbs.add(cb); return () => this.jobCbs.delete(cb); }
  onChanged(cb) { this.changeCbs.add(cb); return () => this.changeCbs.delete(cb); }

  async loadJobs(op = 'jobs.list') {
    const { jobs } = await this.request(op);
    this.jobs = new Map(jobs.map((j) => [j.id, j]));
    this.notify();
  }

  /** Run a changing operation and wait for its outcome. Resolves with the finished job, whatever the outcome. */
  async run(op, payload) {
    let { job } = await this.request(op, payload);
    this.track(job);
    const { id } = job;
    while (job.state === 'running') {
      await new Promise((resolve) => {
        const t = setTimeout(done, 2000);
        const off = this.onJobs(() => { if (this.jobs.get(id)?.state !== 'running') done(); });
        function done() { clearTimeout(t); off(); resolve(); }
      });
      const known = this.jobs.get(id);
      job = known && known.state !== 'running' ? known : (await this.request('jobs.get', { id })).job;
      this.track(job);
    }
    return job;
  }

  /** All of a folder (or its first `want` entries). */
  async list(path, opts = {}, want = Infinity) {
    let page = await this.request('list', { path, ...opts });
    const seen = new Map(page.entries.map((e) => [e.name, e]));
    while (page.next !== undefined && seen.size < want) {
      page = await this.request('list', { path, ...opts, cursor: page.next });
      for (const e of page.entries) seen.set(e.name, e); // a file added meanwhile can shift pages
    }
    return { ...page, entries: [...seen.values()] };
  }

  async upload(file, meta) {
    const s = await this.pifi.openStream('upload', { size: file.size, mtime: file.lastModified, ...meta });
    let written = 0;
    let job;
    let failed;
    let wake = () => undefined;
    const reading = (async () => {
      const lines = new Lines();
      for await (const chunk of s) {
        lines.push(chunk);
        for (let m; (m = lines.next());) { if (m.job) job = m.job; else written = m.written; }
        wake();
      }
    })().catch((err) => { failed = err; }).finally(() => wake());
    try {
      for (let sent = 0; sent < file.size && !failed;) {
        while (sent - written > WINDOW && !failed) await new Promise((r) => { wake = r; });
        if (failed) break;
        const bytes = new Uint8Array(await file.slice(sent, sent + SLICE).arrayBuffer());
        await s.write(bytes);
        sent += bytes.length;
      }
      if (!failed) await s.end();
    } catch (err) {
      failed ??= err;
      s.abort('Cancelled.'); // the file could not be read, or the stream is gone already
    }
    await reading;
    if (failed || !job) throw failed ?? new Error('The transfer did not finish.');
    this.track(job);
    return job;
  }

  /** Resolves with { name, blob }. `max` refuses early, before anything big is loaded. */
  async download(paths, { preview = false, mime = 'application/octet-stream', max = Infinity, onProgress } = {}) {
    const s = await this.pifi.openStream('download', { paths, preview });
    s.end().catch(() => undefined); // we have nothing to send
    const lines = new Lines();
    let head;
    let got = 0;
    let loose = [];
    let looseBytes = 0;
    const parts = [];
    for await (const chunk of s) {
      let data = chunk;
      if (!head) {
        lines.push(chunk);
        head = lines.next();
        if (!head) continue;
        if (head.size > max) { s.abort('Cancelled.'); throw new Error('This file is too large to show here. Download it instead.'); }
        data = lines.buf;
      }
      got += data.length;
      loose.push(data);
      looseBytes += data.length;
      // Browsers can move Blobs out of memory, which matters for big files on phones.
      if (looseBytes > 8 * 1024 * 1024) { parts.push(new Blob(loose)); loose = []; looseBytes = 0; }
      onProgress?.(got, head.size);
    }
    if (!head || (head.exact && got !== head.size)) throw new Error('The transfer did not finish.');
    return { name: head.name, mtime: head.mtime, blob: new Blob([...parts, ...loose], { type: mime }) };
  }
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
