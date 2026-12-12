/** App icons: path rules, file checks, and the apps.icon wire op. */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ICON_MAX_BYTES, iconPathProblem, loadAppIcon } from '../src/appIcon.js';
import { ManifestSchema } from '../src/registry.js';
import { shutdownPeerLibrary } from '../src/peer.js';
import { installApp, makeHome, startDaemon } from './helpers.js';
import { fakeTransports, openSession, pair, TestPhone } from './phone-helpers.js';
import { rm } from 'node:fs/promises';

after(() => shutdownPeerLibrary());

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-but-signed')]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#39f"/></svg>';

async function appDir(): Promise<{ home: string; dir: string }> {
  const home = await makeHome();
  const dir = path.join(home, 'app');
  await mkdir(dir, { recursive: true });
  return { home, dir };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { code?: string }).code ?? 'NO_CODE';
  }
  return 'OK';
}

test('iconPathProblem: only plain relative .png/.svg paths pass', () => {
  for (const ok of ['icon.png', 'assets/icon.svg', 'a/b/c.PNG']) assert.equal(iconPathProblem(ok), undefined, ok);
  for (const bad of ['', '/etc/passwd.png', '../icon.png', 'a/../b.png', 'a//b.png', './icon.png', 'C:icon.png', 'a\\b.png', 'icon.jpg', 'icon', 'x'.repeat(101) + '.png']) {
    assert.notEqual(iconPathProblem(bad), undefined, bad);
  }
});

test('manifest: icon is optional, validated, and typos in other keys are still rejected', () => {
  const base = { name: 'demo', version: '1.0.0', command: 'node', memoryMB: 10 };
  assert.equal(ManifestSchema.safeParse(base).success, true);
  assert.equal(ManifestSchema.safeParse({ ...base, icon: 'icon.png' }).success, true);
  assert.equal(ManifestSchema.safeParse({ ...base, icon: '../x.png' }).success, false);
  assert.equal(ManifestSchema.safeParse({ ...base, icn: 'icon.png' }).success, false);
});

test('loadAppIcon: accepts a real PNG and a clean SVG, returns base64', async () => {
  const { home, dir } = await appDir();
  try {
    await writeFile(path.join(dir, 'icon.png'), PNG);
    await writeFile(path.join(dir, 'icon.svg'), SVG);
    const png = await loadAppIcon(dir, 'icon.png');
    assert.equal(png.mime, 'image/png');
    assert.deepEqual(Buffer.from(png.data, 'base64'), PNG);
    const svg = await loadAppIcon(dir, 'icon.svg');
    assert.equal(svg.mime, 'image/svg+xml');
    assert.equal(Buffer.from(svg.data, 'base64').toString(), SVG);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('loadAppIcon: refuses missing, oversized, mislabelled, scripted, and escaping files', async () => {
  const { home, dir } = await appDir();
  try {
    assert.equal(await codeOf(loadAppIcon(dir, undefined)), 'NOT_FOUND');
    assert.equal(await codeOf(loadAppIcon(dir, 'nope.png')), 'NOT_FOUND');

    await writeFile(path.join(dir, 'big.png'), Buffer.concat([PNG, Buffer.alloc(ICON_MAX_BYTES)]));
    assert.equal(await codeOf(loadAppIcon(dir, 'big.png')), 'BAD_REQUEST');

    await writeFile(path.join(dir, 'fake.png'), 'this is not a png');
    assert.equal(await codeOf(loadAppIcon(dir, 'fake.png')), 'BAD_REQUEST');

    await writeFile(path.join(dir, 'png-as-svg.svg'), PNG);
    assert.equal(await codeOf(loadAppIcon(dir, 'png-as-svg.svg')), 'BAD_REQUEST');

    for (const [file, body] of [
      ['script.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      ['onload.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"></svg>'],
      ['foreign.svg', '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>'],
      ['external.svg', '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>'],
    ] as const) {
      await writeFile(path.join(dir, file), body);
      assert.equal(await codeOf(loadAppIcon(dir, file)), 'BAD_REQUEST', file);
    }

    // An internal reference (#id) is fine.
    await writeFile(path.join(dir, 'ok-ref.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="a"/></defs><use href="#a"/></svg>');
    assert.equal((await loadAppIcon(dir, 'ok-ref.svg')).mime, 'image/svg+xml');

    // A symlink inside the folder that points outside it must not be followed.
    const outside = path.join(home, 'secret.png');
    await writeFile(outside, PNG);
    await symlink(outside, path.join(dir, 'link.png'));
    assert.equal(await codeOf(loadAppIcon(dir, 'link.png')), 'BAD_REQUEST');

    assert.equal(await codeOf(loadAppIcon(dir, '../secret.png')), 'BAD_REQUEST');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('wire: apps.list says hasIcon, apps.icon returns the file, apps without one get NOT_FOUND', async () => {
  const home = await makeHome();
  const tr = fakeTransports();
  // Install before the daemon starts, so the manifest is read with its icon field.
  const echoDir = await installApp(home, 'echo', { icon: 'icon.png' });
  await writeFile(path.join(echoDir, 'icon.png'), PNG);
  await installApp(home, 'mute');
  const t = await startDaemon({ home, transportFactory: tr.factory });
  try {
    const phone = new TestPhone();
    await pair(t.daemon, phone);
    const { client } = await openSession(t.daemon, phone, tr);

    const list = (await client.call('1', 'apps.list')) as { payload: Array<{ name: string; hasIcon: boolean }> };
    assert.equal(list.payload.find((a) => a.name === 'echo')?.hasIcon, true);
    assert.equal(list.payload.find((a) => a.name === 'mute')?.hasIcon, false);

    const icon = (await client.call('2', 'apps.icon', { name: 'echo' })) as { ok: boolean; payload: { mime: string; data: string } };
    assert.equal(icon.ok, true);
    assert.equal(icon.payload.mime, 'image/png');
    assert.deepEqual(Buffer.from(icon.payload.data, 'base64'), PNG);

    assert.equal(((await client.call('3', 'apps.icon', { name: 'mute' })) as { error: { code: string } }).error.code, 'NOT_FOUND');
    assert.equal(((await client.call('4', 'apps.icon', {})) as { error: { code: string } }).error.code, 'BAD_REQUEST');
    assert.equal(((await client.call('5', 'apps.icon', { name: 'ghost' })) as { error: { code: string } }).error.code, 'NOT_FOUND');
  } finally {
    await t.cleanup();
  }
});
