/** Streams on the data channel: order under backpressure, and cleanup. */
import { describe, expect, it } from 'vitest';
import { WireClient } from '../src/core/wireClient.js';
import { FakeDataChannel } from './fakes.js';

function setup() {
  const channel = new FakeDataChannel();
  channel.open();
  const client = new WireClient(channel as unknown as RTCDataChannel);
  channel.onSend = (d) => {
    const f = typeof d === 'string' ? JSON.parse(d) : undefined;
    if (f?.t === 's.open') queueMicrotask(() => channel.receive(JSON.stringify({ t: 's.ok', sid: f.sid })));
  };
  const drain = (): void => { channel.bufferedAmount = 0; channel.dispatchEvent(new Event('bufferedamountlow')); };
  /** What was sent, in order: a chunk's first byte, or a frame's type. */
  const sent = (): unknown[] => channel.sent.map((d) => (typeof d === 'string' ? JSON.parse(d).t : new Uint8Array(d)[4])).filter((x) => x !== 's.open');
  return { channel, client, drain, sent };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('phone -> Pi streams', () => {
  it('neither end() nor a later write overtakes chunks that wait for the channel to drain', async () => {
    const { channel, client, drain, sent } = setup();
    const s = await client.openStream('files', 'upload');
    channel.bufferedAmount = 64 * 1024 * 1024;
    const writes = [s.write(Uint8Array.of(1)), s.write(Uint8Array.of(2))];
    await settle();
    channel.bufferedAmount = 0; // drained, but the event has not fired yet
    writes.push(s.write(Uint8Array.of(3)));
    s.end();
    await settle();
    drain();
    await Promise.all(writes);
    await settle();
    expect(sent()).toEqual([1, 2, 3, 's.end']);
    client.close();
  });

  it('a stream is forgotten once both sides ended, so a connection never runs out', async () => {
    const { channel, client } = setup();
    for (let i = 0; i < 40; i++) {
      const s = await client.openStream('files', 'upload');
      if (i % 2) { s.end(); await settle(); channel.receive(JSON.stringify({ t: 's.end', sid: s.sid })); }
      else { channel.receive(JSON.stringify({ t: 's.end', sid: s.sid })); s.end(); await settle(); }
    }
    client.close();
  });

  it('a write that waits is rejected when the connection drops', async () => {
    const { channel, client } = setup();
    const s = await client.openStream('files', 'upload');
    channel.bufferedAmount = 64 * 1024 * 1024;
    const w = s.write(Uint8Array.of(1));
    await settle();
    channel.close();
    await expect(w).rejects.toThrow();
    client.close();
  });
});
