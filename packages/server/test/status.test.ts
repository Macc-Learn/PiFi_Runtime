/** The public status page and its counters. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { SignalCloseCode } from '@pifi/protocol';
import { SlidingCounter } from '../src/stats.js';
import { makePi, registerPi, sleep, startServer, TestWs, waitFor } from './helpers.js';

function request(port: number, p: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('/stats counts online Pis and the sessions they report', async () => {
  const s = await startServer();
  try {
    const stats = async () => JSON.parse((await request(s.server.port, '/stats')).body.toString());
    assert.deepEqual(await stats(), { pisOnline: 0, sessions24h: 0 });
    const a = await registerPi(s.url, makePi());
    await registerPi(s.url, makePi());
    a.ws.send({ type: 'pi.session' });
    await waitFor(async () => (await stats()).sessions24h === 1, 2000, 'session counted');
    assert.equal((await stats()).pisOnline, 2);

    a.ws.send({ type: 'pi.session' }); // within 2 s: ignored, so one Pi can't inflate the number
    await sleep(100);
    assert.equal((await stats()).sessions24h, 1);
    assert.equal(await a.ws.silentFor(100), true, 'no reply, and the Pi stays connected');

    const res = await request(s.server.port, '/stats');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['content-type'], 'application/json');
  } finally {
    await s.stop();
  }
});

test('pi.session before registration, or from a phone, is a protocol violation', async () => {
  const s = await startServer();
  try {
    const pi = makePi();
    const early = await TestWs.connect(s.url);
    early.send({ type: 'pi.hello', deviceId: pi.deviceId, publicKey: pi.publicKey });
    await early.next();
    early.send({ type: 'pi.session' });
    assert.equal((await early.closed).code, SignalCloseCode.PROTOCOL_VIOLATION);

    const online = makePi();
    await registerPi(s.url, online);
    const phone = await TestWs.connect(s.url);
    phone.send({ type: 'query', deviceId: online.deviceId });
    await phone.next();
    phone.send({ type: 'pi.session' });
    assert.equal((await phone.closed).code, SignalCloseCode.PROTOCOL_VIOLATION);
    assert.equal(s.server.hub.sessions24h.total(), 0);
  } finally {
    await s.stop();
  }
});

test('the status page is served with a strict content policy, gzip, and nothing external', async () => {
  const s = await startServer();
  try {
    const page = await request(s.server.port, '/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-type']), /text\/html/);
    const csp = String(page.headers['content-security-policy']);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    const html = page.body.toString();
    assert.match(html, /Pis waiting/);
    assert.match(html, /Peers established/);
    assert.doesNotMatch(html, /https?:\/\//, 'no external URLs at all');
    assert.doesNotMatch(html, /<script>(?!<\/)/, 'no inline scripts');
    assert.doesNotMatch(html, /button on|press the button|hardware/i, 'instructions describe the terminal flow');
    assert.match(html, /<code>pair<\/code>/);

    const scriptPath = /src="\.?(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
    assert.ok(scriptPath, 'script tag points at a bundled asset');
    const js = await request(s.server.port, scriptPath, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(js.status, 200);
    assert.equal(js.headers['content-encoding'], 'gzip');
    assert.match(String(js.headers['cache-control']), /immutable/);
    const code = gunzipSync(js.body).toString();
    assert.match(code, /WebGL/, 'Three.js is bundled in');
    assert.doesNotMatch(code, /cdnjs|googleapis|unpkg|jsdelivr/, 'nothing loaded from CDNs');

    assert.equal((await request(s.server.port, '/', { method: 'POST' })).status, 405);
  } finally {
    await s.stop();
  }
});

test('SlidingCounter keeps exactly the last 24 hours (fake clock)', () => {
  let now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const c = new SlidingCounter(() => now);
  c.record();
  c.record();
  now += 60 * 60_000; // +1 h
  c.record();
  assert.equal(c.total(), 3);
  now += 23 * 60 * 60_000; // the first two are now exactly 24 h old
  assert.equal(c.total(), 1);
  now += 60 * 60_000;
  assert.equal(c.total(), 0);
  now += 10 * 24 * 60 * 60_000; // long idle gaps are fine
  c.record();
  assert.equal(c.total(), 1);
});
