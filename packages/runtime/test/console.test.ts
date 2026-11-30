/** The daemon console: typing `pair` while the daemon runs prints the QR code. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { startConsole } from '../src/console.js';
import { startDaemon, waitFor } from './helpers.js';

const QR_CHARS = /[█▀▄]/;

function harness(t: Awaited<ReturnType<typeof startDaemon>>) {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.on('data', (c) => (text += c));
  let quit = 0;
  const con = startConsole(t.daemon, { input, output, onQuit: () => quit++, frontend: 'https://shell.example' });
  return {
    type: (line: string) => input.write(`${line}\n`),
    text: () => text,
    quits: () => quit,
    con,
  };
}

test('console: `pair` prints a QR code and a link for this Pi; `cancel` revokes it', async () => {
  const t = await startDaemon();
  try {
    const h = harness(t);
    assert.match(h.text(), /Type `pair` to show a pairing QR code/);
    h.type('pair');
    await waitFor(() => h.text().includes('Pair link:'), 3000, 'pair output');
    assert.ok(QR_CHARS.test(h.text()), 'QR block characters printed');
    const id = t.daemon.identity.deviceId;
    assert.match(h.text(), new RegExp(`Pair link: https://shell\\.example/pair#id=${id}&s=[A-Za-z0-9_-]{22}`));
    assert.match(h.text(), /Open this on https:\/\/shell\.example/);
    assert.match(h.text(), /type `cancel`/);
    assert.equal(t.daemon.pairing.status().active, true);

    h.type('cancel');
    await waitFor(() => h.text().includes('pairing code revoked'), 2000, 'cancel');
    assert.equal(t.daemon.pairing.status().active, false);
    h.con.close();
  } finally {
    await t.cleanup();
  }
});

test('console: pair with a custom lifetime; bad input is explained, not fatal', async () => {
  const t = await startDaemon();
  try {
    const h = harness(t);
    h.type('pair 120');
    await waitFor(() => h.text().includes('(2 min)'), 3000, 'pair 120');
    h.type('pair abc');
    await waitFor(() => h.text().includes('usage: pair [seconds]'), 2000, 'usage');
    h.type('pair 99999');
    await waitFor(() => /pair: ttlSec must be/.test(h.text()), 2000, 'range error');
    h.type('reboot');
    await waitFor(() => h.text().includes('unknown command "reboot"'), 2000, 'unknown');
    h.con.close();
  } finally {
    await t.cleanup();
  }
});

test('console: status, devices, help and quit', async () => {
  const t = await startDaemon({ apps: ['echo'] });
  try {
    const h = harness(t);
    h.type('status');
    await waitFor(() => h.text().includes('apps       echo:stopped'), 2000, 'status');
    assert.match(h.text(), new RegExp(`device     ${t.daemon.identity.deviceId}`));
    assert.match(h.text(), /signaling  disabled/);
    h.type('devices');
    await waitFor(() => h.text().includes('no paired phones'), 2000, 'devices');
    h.type('help');
    await waitFor(() => h.text().includes('quit             stop all apps and exit'), 2000, 'help');
    assert.doesNotMatch(h.text(), /button/i, 'no hardware buttons mentioned');
    h.type('quit');
    await waitFor(() => h.quits() === 1, 2000, 'quit');
  } finally {
    await t.cleanup();
  }
});
