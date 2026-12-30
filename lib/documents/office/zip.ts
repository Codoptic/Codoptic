/**
 * A small ZIP reader and writer for Office files. Reads only what is needed, refuses what is unsafe, and writes
 * deflated entries with CRC-32 from node:zlib. No package is used: the limits and the refusals live here.
 *
 * Refused: entries past the count or size limits, a compression ratio that looks like a bomb, paths that leave the
 * archive (absolute, drive letters, `..`), links, duplicate names, encrypted entries, unknown compression methods, and
 * bad checksums. Nothing is extracted to disk.
 */
import { crc32, inflateRawSync, deflateRawSync } from 'node:zlib';

export const ZIP_LIMITS: { maxEntries: number; maxBytes: number; maxEntryBytes: number; maxRatio: number; ratioCheckBytes: number } = {
  maxEntries: 2000,
  /** Total unpacked bytes across all entries. */
  maxBytes: 64 * 1024 * 1024,
  /** Largest single entry once unpacked. */
  maxEntryBytes: 32 * 1024 * 1024,
  /** Unpacked size over packed size. Office XML is text and compresses far below this; more is a bomb. */
  maxRatio: 100,
  /** Ratios are checked only past this size, so tiny entries are not refused for compressing well. */
  ratioCheckBytes: 1024 * 1024,
};

export type ZipRefusal = 'damaged' | 'password' | 'unsafe' | 'too_big' | 'unsupported';
export type ZipResult = { ok: true; entries: Map<string, Buffer> } | { ok: false; code: ZipRefusal; reason: string };

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export function safeEntryName(name: string): string | undefined {
  if (!name || name.length > 260 || name.includes('\0') || name.includes('\\')) return undefined;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return undefined;
  const parts = name.split('/');
  if (parts.some((part) => part === '..' || part === '.')) return undefined;
  return name;
}

/** Reads every entry, or says why not. `limits` can be lowered in tests. */
export function readZip(buffer: Buffer, limits: Partial<typeof ZIP_LIMITS> = {}): ZipResult {
  const lim = { ...ZIP_LIMITS, ...limits };
  try {
    const start = Math.max(0, buffer.length - 65557);
    let eocd = -1;
    for (let i = buffer.length - 22; i >= start; i--) {
      if (buffer.readUInt32LE(i) === EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return { ok: false, code: 'damaged', reason: 'it is not a readable ZIP package' };
    const count = buffer.readUInt16LE(eocd + 10);
    const size = buffer.readUInt32LE(eocd + 12);
    const offset = buffer.readUInt32LE(eocd + 16);
    if (count > lim.maxEntries) return { ok: false, code: 'too_big', reason: `it has ${count} parts; the limit is ${lim.maxEntries}` };
    if (offset + size > buffer.length) return { ok: false, code: 'damaged', reason: 'its directory runs past the end of the file' };

    const entries = new Map<string, Buffer>();
    let total = 0;
    let p = offset;
    for (let n = 0; n < count; n++) {
      if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== CENTRAL) return { ok: false, code: 'damaged', reason: 'its directory is damaged' };
      const flags = buffer.readUInt16LE(p + 8);
      const method = buffer.readUInt16LE(p + 10);
      const crc = buffer.readUInt32LE(p + 16);
      const packed = buffer.readUInt32LE(p + 20);
      const unpacked = buffer.readUInt32LE(p + 24);
      const nameLen = buffer.readUInt16LE(p + 28);
      const extraLen = buffer.readUInt16LE(p + 30);
      const commentLen = buffer.readUInt16LE(p + 32);
      const external = buffer.readUInt32LE(p + 38);
      const local = buffer.readUInt32LE(p + 42);
      const rawName = buffer.subarray(p + 46, p + 46 + nameLen).toString('utf8');
      p += 46 + nameLen + extraLen + commentLen;

      if (flags & 0x1) return { ok: false, code: 'password', reason: 'it is password-protected' };
      const name = safeEntryName(rawName);
      if (!name) return { ok: false, code: 'unsafe', reason: `it holds a part with an unsafe name (${rawName.slice(0, 60)})` };
      if (entries.has(name)) return { ok: false, code: 'unsafe', reason: `it holds two parts called ${name}` };
      const unixMode = external >>> 16;
      if ((unixMode & 0xf000) === 0xa000) return { ok: false, code: 'unsafe', reason: `it holds a link (${name}), which is not followed` };
      if (method !== 0 && method !== 8) return { ok: false, code: 'unsupported', reason: `part ${name} uses an unsupported compression method` };
      if (unpacked > lim.maxEntryBytes) return { ok: false, code: 'too_big', reason: `part ${name} is larger than ${lim.maxEntryBytes >> 20} MB once unpacked` };
      total += unpacked;
      if (total > lim.maxBytes) return { ok: false, code: 'too_big', reason: `the file unpacks to more than ${lim.maxBytes >> 20} MB` };
      if (unpacked > lim.ratioCheckBytes && packed > 0 && unpacked / packed > lim.maxRatio) return { ok: false, code: 'unsafe', reason: `part ${name} packs far too small for its size; it is refused as a possible bomb` };

      if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== LOCAL) return { ok: false, code: 'damaged', reason: `part ${name} is damaged` };
      const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const packedBytes = buffer.subarray(dataStart, dataStart + packed);
      if (packedBytes.length !== packed) return { ok: false, code: 'damaged', reason: `part ${name} is cut short` };
      let data: Buffer;
      try {
        data = method === 0 ? Buffer.from(packedBytes) : inflateRawSync(packedBytes, { maxOutputLength: Math.max(1, unpacked) });
      } catch {
        return { ok: false, code: 'damaged', reason: `part ${name} cannot be unpacked` };
      }
      if (data.length !== unpacked || crc32(data) !== crc) return { ok: false, code: 'damaged', reason: `part ${name} fails its checksum` };
      entries.set(name, data);
    }
    return { ok: true, entries };
  } catch {
    return { ok: false, code: 'damaged', reason: 'it is not a readable ZIP package' };
  }
}

/** Writes entries in the order given. Each is deflated; directories are not written, so names are file paths only. */
export function writeZip(entries: Map<string, Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // names are UTF-8
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}
