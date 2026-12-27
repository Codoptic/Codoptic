import { promises as fsp, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DEFAULT_LIMITS, isInside, isLibraryPath, safeMemberPath, type ReadLimits } from './limits';

/** A library member is listed only as its package.json (for a name and version). */
function listedInLibrary(memberPath: string): boolean {
  return !isLibraryPath(memberPath) || path.posix.basename(memberPath) === 'package.json';
}
import { ReverseRefusal } from './scan';

/**
 * Where a target's members come from. Each source lists its members with their declared sizes and reads one
 * member at a time, never more than the caller's byte cap. Nothing is extracted to disk and nothing is run.
 */
export interface SourceEntry {
  path: string;
  size: number;
  type: 'file' | 'dir';
  /** Set when the member is listed but never read, with the reason. */
  skip?: string;
}

export interface Source {
  entries: SourceEntry[];
  read(entryPath: string, maxBytes: number): Buffer;
  close(): void;
}

const PROTECTED_PATHS: Array<[RegExp, string]> = [
  [/(^|\/)SC_Info\//, 'copy-protection data (FairPlay), not read'],
  [/(^|\/)_MASReceipt\//, 'store receipt (copy-protection), not read'],
  [/\.drm$/i, 'rights-managed file, not read'],
];

const CREDENTIAL_PATHS: Array<[RegExp, string]> = [
  [/(^|\/)\.env(\.[^/]*)?$/i, 'environment file that may hold credentials, not read'],
  [/\.(pem|key|p12|pfx|keystore|jks|mobileprovision)$/i, 'key or certificate file, not read'],
  [/(^|\/)(\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?)$/, 'credential file, not read'],
  [/(^|\/)credentials(\.json|\.ya?ml)?$/i, 'credential file, not read'],
];

/** The reason a member must not be read at all (copy protection or credentials), or null. */
export function protectedReason(memberPath: string): string | null {
  for (const [pattern, reason] of [...PROTECTED_PATHS, ...CREDENTIAL_PATHS]) if (pattern.test(memberPath)) return reason;
  return null;
}

const SKIP_FOLDERS = new Set(['.git']);

/** A folder or repository. Symbolic links are listed and never followed. */
/**
 * Counts app members against the member limit and library summaries against their own, so a dependency tree
 * cannot refuse an app. Library summaries past their limit are dropped and counted once.
 */
function counter(limits: ReadLimits) {
  let app = 0;
  let appDropped = 0;
  let libraries = 0;
  let libraryDropped = 0;
  let visited = 0;
  return {
    appFull: (): boolean => app >= limits.maxMembers,
    visit: (): boolean => {
      visited += 1;
      return visited <= limits.maxWalk;
    },
    accept(memberPath: string): boolean {
      if (!isLibraryPath(memberPath)) {
        if (app >= limits.maxMembers) {
          appDropped += 1;
          return false;
        }
        app += 1;
        return true;
      }
      if (libraries >= limits.maxLibraryFiles) {
        libraryDropped += 1;
        return false;
      }
      libraries += 1;
      return true;
    },
    dropped: (): { app: number; libraries: number } => ({ app: appDropped, libraries: libraryDropped }),
  };
}

/** One note each for the members and library summaries that were past their limits. */
function droppedNote(dropped: { app: number; libraries: number }, limits: ReadLimits): SourceEntry[] {
  const notes: SourceEntry[] = [];
  if (dropped.app > 0) notes.push({ path: '(app members)', size: 0, type: 'file', skip: `${dropped.app} app members past the limit of ${limits.maxMembers}, not listed` });
  if (dropped.libraries > 0) notes.push({ path: '(library summaries)', size: 0, type: 'file', skip: `${dropped.libraries} library summaries past the limit of ${limits.maxLibraryFiles}, not read` });
  return notes;
}

export function folderSource(root: string, limits: ReadLimits = DEFAULT_LIMITS): Source {
  const entries: SourceEntry[] = [];
  const counted = counter(limits);
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > limits.maxDepth || counted.appFull()) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (counted.appFull() || !counted.visit()) return;
      const abs = path.join(dir, name);
      const memberPath = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink()) {
        if (counted.accept(memberPath)) entries.push({ path: memberPath, size: 0, type: 'file', skip: 'symbolic link, not followed' });
      } else if (stat.isDirectory()) {
        if (SKIP_FOLDERS.has(name)) {
          if (counted.accept(memberPath)) entries.push({ path: memberPath, size: 0, type: 'dir', skip: 'version-control data, not read' });
        } else walk(abs, memberPath, depth + 1);
      } else if (stat.isFile() && listedInLibrary(memberPath)) {
        if (counted.accept(memberPath)) entries.push({ path: memberPath, size: stat.size, type: 'file', skip: protectedReason(memberPath) ?? undefined });
      }
    }
  };
  walk(path.resolve(root), '', 1);
  entries.push(...droppedNote(counted.dropped(), limits));
  return {
    entries,
    read(entryPath, maxBytes) {
      const abs = path.resolve(root, entryPath);
      if (!isInside(root, abs)) throw new ReverseRefusal(`${entryPath} is outside the target`);
      const stat = lstatSync(abs);
      if (!stat.isFile()) throw new ReverseRefusal(`${entryPath} is not a plain file`);
      return readBounded(abs, maxBytes, entryPath);
    },
    close() {},
  };
}

/** Reads a whole file up to `maxBytes`, refusing rather than truncating. */
export function readBounded(file: string, maxBytes: number, label: string): Buffer {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size > maxBytes) throw new ReverseRefusal(`${label} is ${size} bytes; the read limit is ${maxBytes}`);
    const buf = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const n = readSync(fd, buf, offset, size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === size ? buf : buf.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

/** Reads `length` bytes at `position` from an open file, refusing a short read. */
function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, position);
  if (n !== length) throw new ReverseRefusal('the file ends before the data it describes');
  return buf;
}

/** An Electron asar archive: a JSON header of files, each read by offset. */
export function asarSource(file: string, limits: ReadLimits = DEFAULT_LIMITS): Source {
  const fd = openSync(file, 'r');
  const size = fstatSync(fd).size;
  const head = readAt(fd, 0, 16);
  if (head.readUInt32LE(0) !== 4 || size < 16) throw new ReverseRefusal('not an asar archive');
  const headerPickleLen = head.readUInt32LE(4);
  const jsonLen = head.readUInt32LE(12);
  if (headerPickleLen < 8 || headerPickleLen > limits.maxEntryBytes || jsonLen > headerPickleLen - 4) throw new ReverseRefusal('the asar header is malformed or too large');
  const json = readAt(fd, 16, jsonLen).toString('utf8');
  let tree: unknown;
  try {
    tree = JSON.parse(json);
  } catch {
    throw new ReverseRefusal('the asar header is not valid JSON');
  }
  const dataStart = 8 + headerPickleLen;
  const entries: SourceEntry[] = [];
  const counted = counter(limits);
  const push = (entry: SourceEntry): void => {
    if (counted.accept(entry.path)) entries.push(entry);
  };
  const meta = new Map<string, { offset: number; size: number; unpacked: boolean }>();
  const walk = (node: unknown, prefix: string, depth: number): void => {
    if (depth > limits.maxDepth) throw new ReverseRefusal(`the archive nests deeper than ${limits.maxDepth} folders`);
    if (!counted.visit()) throw new ReverseRefusal(`the archive has more entries than the walk limit of ${limits.maxWalk}`);
    const files = (node as { files?: Record<string, unknown> })?.files;
    if (!files || typeof files !== 'object') return;
    for (const [name, child] of Object.entries(files)) {
      const member = prefix ? `${prefix}/${name}` : name;
      const info = child as { size?: number; offset?: string; unpacked?: boolean; files?: unknown; link?: string };
      // Library folders are walked for their package.json files, and not listed; their other files never count.
      if (info.files && isLibraryPath(member)) {
        walk(child, member, depth + 1);
        continue;
      }
      if (!listedInLibrary(member)) continue;
      const safe = safeMemberPath(member);
      if (!safe || safe !== member) {
        push({ path: member, size: 0, type: 'file', skip: 'path escapes the archive, not read' });
        continue;
      }
      if (typeof info.link === 'string') {
        push({ path: member, size: 0, type: 'file', skip: 'symbolic link, not followed' });
      } else if (info.files) {
        push({ path: member, size: 0, type: 'dir' });
        walk(child, member, depth + 1);
      } else {
        const fileSize = Number(info.size ?? 0);
        const offset = Number(info.offset ?? NaN);
        const reason = protectedReason(member);
        if (reason) push({ path: member, size: fileSize, type: 'file', skip: reason });
        else if (info.unpacked) push({ path: member, size: fileSize, type: 'file', skip: 'stored beside the archive (unpacked); not read from here' });
        else if (!Number.isFinite(offset) || dataStart + offset + fileSize > size) push({ path: member, size: fileSize, type: 'file', skip: 'offset outside the archive' });
        else {
          push({ path: member, size: fileSize, type: 'file' });
          meta.set(member, { offset: dataStart + offset, size: fileSize, unpacked: false });
        }
      }
    }
  };
  walk(tree, '', 1);
  entries.push(...droppedNote(counted.dropped(), limits));
  return {
    entries,
    read(entryPath, maxBytes) {
      const info = meta.get(entryPath);
      if (!info) throw new ReverseRefusal(`${entryPath} is not a readable member of the archive`);
      if (info.size > maxBytes) throw new ReverseRefusal(`${entryPath} is ${info.size} bytes; the read limit is ${maxBytes}`);
      return readAt(fd, info.offset, info.size);
    },
    close() {
      closeSync(fd);
    },
  };
}

/** A zip, apk, ipa or jar. Central directory first, then entries on demand with node:zlib. */
export function zipSource(file: string, limits: ReadLimits = DEFAULT_LIMITS): Source {
  const fd = openSync(file, 'r');
  const size = fstatSync(fd).size;
  const tailLen = Math.min(size, 65_557);
  const tail = readAt(fd, size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ReverseRefusal('not a zip archive (no end of central directory)');
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ReverseRefusal('zip64 archives are not read yet');
  if (count > limits.maxWalk) throw new ReverseRefusal(`the archive has ${count} members; the walk limit is ${limits.maxWalk}`);
  if (cdSize > limits.maxEntryBytes || cdOffset + cdSize > size) throw new ReverseRefusal('the central directory is malformed or too large');
  const cd = readAt(fd, cdOffset, cdSize);
  const entries: SourceEntry[] = [];
  const counted = counter(limits);
  const push = (entry: SourceEntry): void => {
    if (counted.accept(entry.path)) entries.push(entry);
  };
  const meta = new Map<string, { localOffset: number; compSize: number; uncompSize: number; method: number }>();
  let p = 0;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new ReverseRefusal('the central directory is malformed');
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const compSize = cd.readUInt32LE(p + 20);
    const uncompSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const mode = cd.readUInt32LE(p + 38) >>> 16;
    const localOffset = cd.readUInt32LE(p + 42);
    const rawName = cd.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    const isDir = rawName.endsWith('/');
    const name = safeMemberPath(rawName);
    if (name && !isDir && !listedInLibrary(name)) continue;
    if (!name) {
      push({ path: rawName, size: 0, type: 'file', skip: 'path escapes the archive (zip slip), not read' });
      continue;
    }
    if (isDir) {
      push({ path: name, size: 0, type: 'dir' });
      continue;
    }
    if ((mode & 0xf000) === 0xa000) {
      push({ path: name, size: 0, type: 'file', skip: 'symbolic link, not followed' });
      continue;
    }
    const reason = protectedReason(name);
    if (reason) {
      push({ path: name, size: uncompSize, type: 'file', skip: reason });
      continue;
    }
    if (flags & 1) {
      push({ path: name, size: uncompSize, type: 'file', skip: 'encrypted entry, not read' });
      continue;
    }
    if (method !== 0 && method !== 8) {
      push({ path: name, size: uncompSize, type: 'file', skip: `compression method ${method} is not read` });
      continue;
    }
    push({ path: name, size: uncompSize, type: 'file' });
    meta.set(name, { localOffset, compSize, uncompSize, method });
  }
  entries.push(...droppedNote(counted.dropped(), limits));
  return {
    entries,
    read(entryPath, maxBytes) {
      const info = meta.get(entryPath);
      if (!info) throw new ReverseRefusal(`${entryPath} is not a readable entry`);
      if (info.uncompSize > limits.maxEntryBytes) throw new ReverseRefusal(`${entryPath} is ${info.uncompSize} bytes; the entry limit is ${limits.maxEntryBytes}`);
      if (info.uncompSize > maxBytes) throw new ReverseRefusal(`${entryPath} is ${info.uncompSize} bytes; the read limit is ${maxBytes}`);
      if (info.compSize > 0 && info.uncompSize / info.compSize > limits.maxZipRatio) throw new ReverseRefusal(`${entryPath} compresses ${Math.round(info.uncompSize / info.compSize)}:1; refused as a possible zip bomb`);
      const local = readAt(fd, info.localOffset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new ReverseRefusal(`${entryPath} has a malformed local header`);
      const dataAt = info.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      if (dataAt + info.compSize > size) throw new ReverseRefusal(`${entryPath} runs past the end of the archive`);
      const raw = readAt(fd, dataAt, info.compSize);
      if (info.method === 0) return raw;
      try {
        return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, info.uncompSize) });
      } catch {
        throw new ReverseRefusal(`${entryPath} inflates to more than its declared ${info.uncompSize} bytes or is damaged`);
      }
    },
    close() {
      closeSync(fd);
    },
  };
}

/** One plain file as a source with one member: a HAR, plist, database or script on its own. */
export function singleFileSource(file: string, limits: ReadLimits = DEFAULT_LIMITS): Source {
  const size = statSync(file).size;
  return {
    entries: [{ path: path.basename(file), size, type: 'file' }],
    read(entryPath, maxBytes) {
      if (entryPath !== path.basename(file)) throw new ReverseRefusal(`${entryPath} is not in this file`);
      return readBounded(file, Math.min(maxBytes, limits.maxFileBytes), entryPath);
    },
    close() {},
  };
}

/** Reads the first bytes of a file for its magic number. */
export async function headBytes(file: string, length = 512): Promise<Buffer> {
  const handle = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
