// The files app: browse, send, receive and manage files on the Pi.
//
// Requests ({ op, payload }), all with virtual paths like "/Storage/Photos":
//   info, list, stat, search, measure, prefs             looking
//   mkdir, create, rename, move, copy, delete            changing; reply { job }
//   trash.list, trash.restore, trash.empty
//   jobs.list, jobs.get, jobs.cancel, jobs.clear         what happened, and what is running
// Streams: upload, download (lib/ops.js describes them)
// Events:  job (progress and outcome), changed ({ dirs })
//
// Settings (`env` in pifi.json): FILES_ROOTS, FILES_TRASH_DAYS. See README.md.
import { createApp } from '@pifi/sdk';
import { Files } from './lib/ops.js';
import { FilesError, explain } from './lib/errors.js';
import { Jobs } from './lib/jobs.js';
import { Vfs } from './lib/vfs.js';

const app = createApp();
const trashDays = Number(process.env.FILES_TRASH_DAYS ?? 30);
if (!Number.isInteger(trashDays) || trashDays < 0) throw new Error('FILES_TRASH_DAYS must be a whole number of days (0 = keep forever)');

const vfs = new Vfs({ dataDir: app.dataDir, roots: process.env.FILES_ROOTS ?? 'Storage=@data' });
const jobs = new Jobs({ dataDir: app.dataDir, emit: (name, data) => app.emit(name, data) });
const files = new Files({ vfs, jobs, trashDays });
await vfs.init();
await jobs.load();

app.onRequest(async (req) => {
  try {
    if (typeof req?.op !== 'string') throw new FilesError('BAD_REQUEST', 'Send { "op": "list", "payload": { "path": "/" } }.');
    return await files.handle(req.op, req.payload);
  } catch (err) {
    const { code, message } = explain(err);
    throw Object.assign(new Error(message), { code });
  }
});
app.onStream('upload', (stream, meta) => files.upload(stream, meta));
app.onStream('download', async (stream, meta) => {
  void (async () => { for await (const _ of stream); })().catch(() => undefined); // the phone sends nothing; notice if it leaves
  await files.download(stream, meta);
});
app.onShutdown(() => jobs.stop());

await app.start();
console.log(`files: ready (${vfs.roots.map((r) => `${r.name}${r.writable ? '' : ' read-only'}${r.real ? '' : ' not connected'}`).join(', ')})`);

const expire = () => files.expireTrash().then((n) => { if (n) console.log(`files: removed ${n} expired trash items`); }, (err) => console.error('files: trash cleanup failed:', err.message));
await expire();
setInterval(expire, 6 * 3600_000).unref();
