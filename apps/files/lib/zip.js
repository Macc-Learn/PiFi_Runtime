/**
 * A small streaming ZIP writer, so a folder can be sent as one file without
 * building it on disk or in memory first. Classic ZIP limits apply: under 4 GB
 * and 65,535 entries (the caller checks both).
 */
import { createReadStream } from 'node:fs';
import { createDeflateRaw } from 'node:zlib';
import { pipeline } from 'node:stream';

export const ZIP_MAX_BYTES = 0xf0000000;
export const ZIP_MAX_ENTRIES = 65_000;

const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(crc, buf) {
  for (let i = 0; i < buf.length; i++) crc = CRC[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

function dosTime(ms) {
  const d = new Date(ms);
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}

/** entries: [{ name: "Photos/a.jpg" or "Photos/", real?, mtime }]. Yields Buffers. */
export async function* zip(entries, signal) {
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const [time, date] = dosTime(e.mtime);
    const isDir = !e.real;
    const flags = 0x0800 | (isDir ? 0 : 0x0008); // UTF-8 names; sizes follow the data
    const method = isDir ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt16LE(name.length, 26);
    const start = offset;
    yield Buffer.concat([local, name]);
    offset += 30 + name.length;

    let crc = 0xffffffff;
    let size = 0;
    let packed = 0;
    if (!isDir) {
      const source = createReadStream(e.real, { signal });
      const deflate = createDeflateRaw({ level: 1 }); // a Pi's CPU matters more than the last few percent
      source.on('data', (c) => { crc = crc32(crc, c); size += c.length; });
      pipeline(source, deflate, () => undefined); // errors surface through the iteration below
      for await (const c of deflate) { packed += c.length; yield c; }
      const tail = Buffer.alloc(16);
      tail.writeUInt32LE(0x08074b50, 0);
      tail.writeUInt32LE((crc ^ 0xffffffff) >>> 0, 4);
      tail.writeUInt32LE(packed, 8);
      tail.writeUInt32LE(size, 12);
      yield tail;
      offset += packed + 16;
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE((crc ^ 0xffffffff) >>> 0, 16);
    c.writeUInt32LE(packed, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(isDir ? 0x10 : 0, 38);
    c.writeUInt32LE(start, 42);
    central.push(c, name);
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([directory, end]);
}
