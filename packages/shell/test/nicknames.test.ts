/** Nicknames, pairing again, and retiring the old key. */
import { describe, expect, it } from 'vitest';
import { pairAndSave } from '../src/core/pairing.js';
import { MemoryStore, piDisplayName, rememberDeviceName, renamePi, retireOldKey } from '../src/core/store.js';
import { MESSAGES } from '../src/ui/messages.js';
import { FakePi, makeEnv } from './fakes.js';

const pairOnce = (store: MemoryStore, pi: FakePi, extra: { nickname?: string; label?: string } = {}) =>
  pairAndSave(store, { deviceId: pi.deviceId, secret: pi.secret, label: extra.label ?? 'Phone', nickname: extra.nickname, signalUrl: 'ws://x', env: makeEnv(pi) });

describe('display name', () => {
  it('falls back from nickname to the Pi-reported name to a short ID', () => {
    const id = 'q'.repeat(52);
    expect(piDisplayName({ deviceId: id, nickname: 'Home NAS', deviceName: 'raspberrypi' })).toBe('Home NAS');
    expect(piDisplayName({ deviceId: id, nickname: '  ', deviceName: 'raspberrypi' })).toBe('raspberrypi');
    expect(piDisplayName({ deviceId: id })).toBe('Pi qqqqqqqq');
  });

  it('rename sets, trims and (when blank) clears the nickname; the reported name is remembered', async () => {
    const store = new MemoryStore();
    const pi = new FakePi();
    await pairOnce(store, pi);
    expect((await renamePi(store, pi.deviceId, '  Living   room  '))?.nickname).toBe('Living room');
    await rememberDeviceName(store, pi.deviceId, 'raspberrypi');
    expect(piDisplayName((await store.getPi(pi.deviceId))!)).toBe('Living room');
    expect((await renamePi(store, pi.deviceId, ''))?.nickname).toBeUndefined();
    expect(piDisplayName((await store.getPi(pi.deviceId))!)).toBe('raspberrypi');
    expect(await renamePi(store, 'z'.repeat(52), 'x')).toBeUndefined();
  });
});

describe('pairing again', () => {
  it('makes a new key, keeps the nickname unless changed, and remembers the old phone ID to retire', async () => {
    const store = new MemoryStore();
    const pi = new FakePi();
    const first = await pairOnce(store, pi, { nickname: 'Home NAS' });
    await rememberDeviceName(store, pi.deviceId, 'raspberrypi');
    const second = await pairOnce(store, pi);
    expect(second.phoneId).not.toBe(first.phoneId);
    expect(second.nickname).toBe('Home NAS');
    expect(second.deviceName).toBe('raspberrypi');
    expect(second.retiredPhoneId).toBe(first.phoneId);
    expect(store.pis.size).toBe(1);

    const third = await pairOnce(store, pi, { nickname: 'Office' });
    expect(third.nickname).toBe('Office');
    expect(third.retiredPhoneId).toBe(first.phoneId); // still the oldest key: it hasn't been revoked yet
  });

  it('a failed re-pair leaves the existing pairing untouched', async () => {
    const store = new MemoryStore();
    const pi = new FakePi();
    const first = await pairOnce(store, pi, { nickname: 'Home NAS' });
    pi.mode = 'reject';
    await expect(pairOnce(store, pi)).rejects.toMatchObject({ code: 'REJECTED' });
    expect(await store.getPi(pi.deviceId)).toEqual(first);
  });

  it('retireOldKey revokes the old phone on the Pi and clears the marker; NOT_FOUND counts as done', async () => {
    const store = new MemoryStore();
    const pi = new FakePi();
    await pairOnce(store, pi);
    const rec = await pairOnce(store, pi);
    const calls: unknown[] = [];
    expect(await retireOldKey(store, rec, async (op, payload) => { calls.push([op, payload]); return {}; })).toBe(true);
    expect(calls).toEqual([['phones.revoke', { phoneId: rec.retiredPhoneId }]]);
    expect((await store.getPi(pi.deviceId))?.retiredPhoneId).toBeUndefined();

    const again = await pairOnce(store, pi);
    const gone = Object.assign(new Error('no such phone'), { code: 'NOT_FOUND' });
    expect(await retireOldKey(store, again, async () => { throw gone; })).toBe(true);
    const offline = Object.assign(new Error('down'), { code: 'DISCONNECTED' });
    const later = await pairOnce(store, pi);
    expect(await retireOldKey(store, later, async () => { throw offline; })).toBe(false);
    expect((await store.getPi(pi.deviceId))?.retiredPhoneId).toBe(later.retiredPhoneId); // retried next time
  });
});

it('UNREACHABLE is plain language, with something to try', () => {
  expect(MESSAGES.UNREACHABLE).toBe("Can't reach your Pi from this network. Try switching to Wi-Fi or mobile data.");
  expect(MESSAGES.UNREACHABLE).not.toMatch(/TURN|ICE|WebRTC|NAT/);
});
