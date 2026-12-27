import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { TargetRecord } from '../target';

/** A temporary state folder for one test. Tests never write under the real ~/.codoptic. */
export function tempState(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-reverse-'));
  const previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
  return {
    dir,
    cleanup: () => {
      if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A tree of files written under `root`, with the paths made as needed. */
export function writeTree(root: string, files: Record<string, string | Buffer>): void {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
}

/** An asar archive with the given files, laid out the way Electron reads them. */
export function makeAsar(files: Record<string, string | Buffer>): Buffer {
  const tree: { files: Record<string, unknown> } = { files: {} };
  const bodies: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const parts = name.split('/');
    let cursor = tree;
    for (const part of parts.slice(0, -1)) {
      cursor.files[part] ??= { files: {} };
      cursor = cursor.files[part] as typeof tree;
    }
    cursor.files[parts[parts.length - 1] ?? ''] = { size: body.length, offset: String(offset) };
    offset += body.length;
    bodies.push(body);
  }
  const json = Buffer.from(JSON.stringify(tree));
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4);
  json.copy(padded);
  const headerPayload = Buffer.alloc(4 + padded.length);
  headerPayload.writeUInt32LE(json.length, 0);
  padded.copy(headerPayload, 4);
  const headerPickle = Buffer.alloc(4 + headerPayload.length);
  headerPickle.writeUInt32LE(headerPayload.length, 0);
  headerPayload.copy(headerPickle, 4);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);
  return Buffer.concat([sizePickle, headerPickle, ...bodies]);
}

export interface ZipEntry {
  name: string;
  data?: string | Buffer;
  /** 0 stored, 8 deflate. */
  method?: 0 | 8;
  /** Unix mode in the high 16 bits of the external attributes, e.g. 0o120777 for a symbolic link. */
  unixMode?: number;
}

/** A zip archive with the given entries, written as-is (the names are not checked, so a test can plant a zip slip). */
export function makeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '');
    const method = entry.method ?? 0;
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const name = Buffer.from(entry.name);
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.unixMode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, comp);
    centrals.push(central, name);
    offset += local.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** A binary property list holding a flat dictionary of strings and small integers. */
export function makeBinaryPlist(dict: Record<string, string | number>): Buffer {
  const keys = Object.keys(dict);
  const objects: Buffer[] = [];
  const encodeString = (text: string): Buffer => {
    const body = Buffer.from(text, 'latin1');
    return Buffer.concat([Buffer.from([0x50 | body.length]), body]);
  };
  const encodeInt = (n: number): Buffer => Buffer.from([0x10, n]);
  // Object 0 is the dictionary, then keys, then values.
  const valueStart = 1 + keys.length;
  objects.push(Buffer.alloc(0));
  for (const key of keys) objects.push(encodeString(key));
  for (const key of keys) {
    const value = dict[key];
    objects.push(typeof value === 'number' ? encodeInt(value) : encodeString(value ?? ''));
  }
  const dictBody = Buffer.concat([
    Buffer.from([0xd0 | keys.length]),
    Buffer.from(keys.map((_, i) => 1 + i)),
    Buffer.from(keys.map((_, i) => valueStart + i)),
  ]);
  objects[0] = dictBody;
  const header = Buffer.from('bplist00');
  let cursor = header.length;
  const offsets: number[] = [];
  const body: Buffer[] = [];
  for (const obj of objects) {
    offsets.push(cursor);
    body.push(obj);
    cursor += obj.length;
  }
  const table = Buffer.from(offsets);
  const trailer = Buffer.alloc(32);
  trailer[6] = 1;
  trailer[7] = 1;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(0n, 16);
  trailer.writeBigUInt64BE(BigInt(cursor), 24);
  return Buffer.concat([header, ...body, table, trailer]);
}

/** A target record for tests, with an id in the form reverse_open makes. */
export function recordFor(file: string, kind: TargetRecord['kind'], extra: Partial<TargetRecord> = {}): TargetRecord {
  return { id: 't_0123456789ab', path: file, kind, right: 'own', declaredAt: new Date(0).toISOString(), ...extra };
}
