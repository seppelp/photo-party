// Streamender ZIP-Schreiber ohne Kompression (JPEGs und Videos lassen sich ohnehin nicht weiter packen).
// ZIP64-Einträge nur dort, wo Offsets/Anzahl die 32-Bit-Grenzen sprengen – so öffnen auch alte Entpacker kleine Archive.
import fs from 'node:fs';
import zlib from 'node:zlib';
import type { Writable } from 'node:stream';

export interface ZipEntry { name: string; path: string; mtime?: Date }

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const write = (out: Writable, buf: Buffer) => new Promise<void>((resolve, reject) => {
  if (out.destroyed) return reject(new Error('Verbindung abgebrochen'));
  if (out.write(buf)) return resolve();
  const gone = () => { out.off('drain', ok); reject(new Error('Verbindung abgebrochen')); };
  const ok = () => { out.off('close', gone); resolve(); };
  out.once('drain', ok); out.once('close', gone);
});

/** Datei stückweise lesen – Videos passen nicht in den Arbeitsspeicher. */
async function* chunks(file: string): AsyncGenerator<Buffer> {
  for await (const c of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) yield c as Buffer;
}

export async function writeZip(out: Writable, entries: ZipEntry[]): Promise<void> {
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;
  for (const e of entries) {
    // Größe und Prüfsumme stehen vor den Daten: Datei einmal für die Prüfsumme lesen, dann schreiben
    let size = 0, crc = 0;
    try { for await (const c of chunks(e.path)) { size += c.length; crc = zlib.crc32(c, crc); } } catch { continue; }
    const name = Buffer.from(e.name, 'utf8');
    const huge = size >= 0xffffffff, size32 = huge ? 0xffffffff : size;   // ab 4 GB: ZIP64-Angaben im Zusatzfeld
    const { time, date } = dosTime(e.mtime ?? new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(huge ? 45 : 20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc >>> 0, 14);
    const big = offset >= 0xffffffff;
    const zip64 = (nums: number[]) => { if (!nums.length) return Buffer.alloc(0); const b = Buffer.alloc(4 + nums.length * 8); b.writeUInt16LE(0x0001, 0); b.writeUInt16LE(nums.length * 8, 2); nums.forEach((n, i) => b.writeBigUInt64LE(BigInt(n), 4 + i * 8)); return b; };
    const localExtra = zip64(huge ? [size, size] : []);
    local.writeUInt32LE(size32, 18); local.writeUInt32LE(size32, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(localExtra.length, 28);
    const extra = zip64([...(huge ? [size, size] : []), ...(big ? [offset] : [])]);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(45, 4); cd.writeUInt16LE(big || huge ? 45 : 20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(time, 12); cd.writeUInt16LE(date, 14); cd.writeUInt32LE(crc >>> 0, 16);
    cd.writeUInt32LE(size32, 20); cd.writeUInt32LE(size32, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt16LE(0, 32); cd.writeUInt16LE(0, 34); cd.writeUInt16LE(0, 36); cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(big ? 0xffffffff : offset, 42);
    central.push(cd, name, extra);
    await write(out, Buffer.concat([local, name, localExtra]));
    for await (const c of chunks(e.path)) await write(out, c);
    offset += 30 + name.length + localExtra.length + size;
    count++;
  }
  const cdBuf = Buffer.concat(central);
  const cdOffset = offset;
  await write(out, cdBuf);
  const needs64 = cdOffset >= 0xffffffff || count >= 0xffff;
  if (needs64) {
    const z = Buffer.alloc(56);
    z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14);
    z.writeUInt32LE(0, 16); z.writeUInt32LE(0, 20); z.writeBigUInt64LE(BigInt(count), 24); z.writeBigUInt64LE(BigInt(count), 32);
    z.writeBigUInt64LE(BigInt(cdBuf.length), 40); z.writeBigUInt64LE(BigInt(cdOffset), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0); loc.writeUInt32LE(0, 4); loc.writeBigUInt64LE(BigInt(cdOffset + cdBuf.length), 8); loc.writeUInt32LE(1, 16);
    await write(out, Buffer.concat([z, loc]));
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(needs64 ? 0xffff : count, 8); end.writeUInt16LE(needs64 ? 0xffff : count, 10);
  end.writeUInt32LE(needs64 ? 0xffffffff : cdBuf.length, 12); end.writeUInt32LE(needs64 ? 0xffffffff : cdOffset, 16);
  await write(out, end);
}

/** Kleines ZIP im Speicher mit Deflate (z. B. für 3MF-Pakete). */
export function zipBuffers(entries: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const comp = zlib.deflateRawSync(e.data);
    const crc = zlib.crc32(e.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(time, 12); cd.writeUInt16LE(date, 14); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(e.data.length, 24);
    cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    parts.push(local, name, comp);
    offset += 30 + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}
