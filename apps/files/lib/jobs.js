/**
 * Every operation that changes something, or takes a while, is a job: it has a
 * state, live progress and a plain sentence about how it ended. Phones get `job`
 * events while it runs; finished jobs stay in a history that survives restarts.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { explain, FilesError } from './errors.js';

const HISTORY = 200;
const EVENT_EVERY_MS = 200;
const MAX_RUNNING = 16;

export class Jobs {
  constructor({ dataDir, emit = () => undefined }) {
    this.file = path.join(dataDir, 'activity.json');
    this.emit = emit;
    this.jobs = new Map(); // id -> { view, abort, finished }
    this.next = 1;
    this.saving = Promise.resolve();
  }

  async load() {
    let saved;
    try { saved = JSON.parse(await readFile(this.file, 'utf8')); } catch { return; } // first run, or unreadable: start empty
    if (!Array.isArray(saved)) return;
    for (const view of saved) if (view && typeof view.id === 'number') this.jobs.set(view.id, { view, finished: Promise.resolve(view) });
    this.next = Math.max(0, ...this.jobs.keys()) + 1;
  }

  /**
   * Start `work(ctx)`. It returns { message, path?, result?, changed? } or throws.
   * ctx: { id, signal, progress(done, total, unit), check() }.
   */
  start(kind, title, work) {
    if ([...this.jobs.values()].filter((j) => j.abort).length >= MAX_RUNNING) throw new FilesError('BUSY', 'Too many operations are running. Wait for one to finish.');
    const abort = new AbortController();
    const view = { id: this.next++, kind, title: title.slice(0, 200), state: 'running', done: 0, total: 0, unit: 'items', startedAt: Date.now() };
    const job = { view, abort };
    this.jobs.set(view.id, job);
    let lastEvent = 0;
    const ctx = {
      id: view.id,
      signal: abort.signal,
      check: () => { if (abort.signal.aborted) throw new FilesError('CANCELLED', 'Cancelled.'); },
      progress: (done, total, unit = 'items') => {
        Object.assign(view, { done, total, unit });
        if (Date.now() - lastEvent >= EVENT_EVERY_MS) { lastEvent = Date.now(); this.emit('job', view); }
      },
    };
    this.emit('job', view);
    job.finished = (async () => work(ctx))().then(
      (out) => {
        Object.assign(view, { state: 'done', message: out.message, path: out.path, result: out.result });
        return out.changed;
      },
      (err) => {
        const why = explain(err);
        const cancelled = abort.signal.aborted || why.code === 'CANCELLED';
        Object.assign(view, { state: cancelled ? 'cancelled' : 'failed', message: cancelled ? 'Cancelled.' : why.message, code: cancelled ? 'CANCELLED' : why.code });
        return err?.changed;
      },
    ).then((changed) => {
      view.endedAt = Date.now();
      job.abort = undefined;
      this.emit('job', view);
      if (changed?.length) this.emit('changed', { dirs: [...new Set(changed)].slice(0, 50) });
      this.trim();
      void this.save();
      return view;
    });
    return job;
  }

  /** Start a job and give it a moment: quick ones are already finished in the reply. */
  async run(kind, title, work, waitMs = 1500) {
    const job = this.start(kind, title, work);
    let timer;
    await Promise.race([job.finished, new Promise((r) => { timer = setTimeout(r, waitMs); })]);
    clearTimeout(timer);
    return { job: { ...job.view } };
  }

  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw new FilesError('NOT_FOUND', 'That operation is no longer in the list.');
    return job.view;
  }

  list(limit = 60) {
    return [...this.jobs.values()].map((j) => j.view).reverse().slice(0, limit);
  }

  cancel(id) {
    const view = this.get(id);
    this.jobs.get(id).abort?.abort();
    return view;
  }

  clear() {
    for (const [id, job] of this.jobs) if (!job.abort) this.jobs.delete(id);
    return this.save();
  }

  async stop() {
    const running = [...this.jobs.values()].filter((j) => j.abort);
    for (const job of running) job.abort.abort();
    await Promise.all(running.map((j) => j.finished));
    await this.save();
  }

  trim() {
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= HISTORY) break;
      if (!job.abort) this.jobs.delete(id);
    }
  }

  save() {
    this.saving = this.saving.then(async () => {
      const done = [...this.jobs.values()].filter((j) => !j.abort).map((j) => j.view);
      await writeFile(`${this.file}.tmp`, JSON.stringify(done), { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
    }).catch((err) => console.error('files: could not save the activity list:', err.code ?? err.message));
    return this.saving;
  }
}
