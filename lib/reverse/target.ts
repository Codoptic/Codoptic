import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';
import { DEFAULT_LIMITS, reverseDir, type ReadLimits } from './limits';
import { ReverseRefusal } from './scan';
import { asarSource, folderSource, headBytes, singleFileSource, zipSource, type Source } from './sources';

/** `own`: the person's own product. `open_source`: a licence found in the target. `authorised`: the person's own words. */
export type Right = 'own' | 'open_source' | 'authorised';

export type TargetKind = 'folder' | 'repo' | 'package' | 'app_bundle' | 'web_bundle' | 'asar' | 'zip' | 'har' | 'plist' | 'sqlite' | 'js' | 'native' | 'unknown';

/** Mach-O (both byte orders, thin and fat), ELF and PE magic numbers. */
const NATIVE_MAGIC = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

export interface TargetRecord {
  id: string;
  path: string;
  kind: TargetKind;
  right: Right;
  /** The licence line found in the target, for open_source. */
  licence?: string;
  /** The person's words, for authorised. */
  words?: string;
  declaredAt: string;
}

const OPEN_LICENCE = /^(?:\W*)(MIT|Apache|BSD|ISC|GNU|GPL|LGPL|AGPL|MPL|Mozilla Public|Eclipse Public|The Unlicense|Creative Commons Zero|CC0)\b/i;

/** Looks at bytes and structure, not the name alone. The name only breaks ties for plain text. */
export async function classifyTarget(abs: string): Promise<TargetKind> {
  const stat = statSync(abs);
  if (stat.isDirectory()) {
    if (path.basename(abs).endsWith('.app') && existsSync(path.join(abs, 'Contents', 'Info.plist'))) return 'app_bundle';
    if (existsSync(path.join(abs, '.git'))) return 'repo';
    if (existsSync(path.join(abs, 'package.json'))) return 'package';
    if (existsSync(path.join(abs, 'index.html'))) return 'web_bundle';
    return 'folder';
  }
  const head = await headBytes(abs, 512);
  if (head.length >= 17 && head.readUInt32LE(0) === 4 && head.readUInt32LE(4) > 8 && head[16] === 0x7b) return 'asar';
  if (head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) || head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) return 'zip';
  if (head.subarray(0, 16).toString('latin1') === 'SQLite format 3\0') return 'sqlite';
  if (head.subarray(0, 8).toString('latin1') === 'bplist00') return 'plist';
  if (head.length >= 4 && (NATIVE_MAGIC.has(head.readUInt32BE(0)) || NATIVE_MAGIC.has(head.readUInt32LE(0)))) return 'native';
  if (head.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || (head[0] === 0x4d && head[1] === 0x5a)) return 'native';
  const text = head.toString('utf8');
  const base = path.basename(abs).toLowerCase();
  if (/^\s*(<\?xml|<!DOCTYPE plist|<plist)/.test(text) || base.endsWith('.plist')) return 'plist';
  if (/^\s*\{/.test(text)) {
    const start = readHead(abs);
    if (/"log"\s*:/.test(start) && /"entries"\s*:/.test(start)) return 'har';
  }
  if (base === 'package.json') return 'package';
  if (/\.(c|m)?js$/.test(base)) return 'js';
  if (/\.html?$/.test(base)) return 'web_bundle';
  return 'unknown';
}

function readHead(abs: string): string {
  return readFileSync(abs).subarray(0, 64 * 1024).toString('utf8');
}

/** The source a target is read from: an archive, a single file, or a folder tree. */
export function sourceFor(record: Pick<TargetRecord, 'path' | 'kind'>, limits: ReadLimits = DEFAULT_LIMITS): Source {
  if (record.kind === 'asar') return asarSource(record.path, limits);
  if (record.kind === 'zip') return zipSource(record.path, limits);
  if (statSync(record.path).isDirectory()) return folderSource(record.path, limits);
  return singleFileSource(record.path, limits);
}

/** The first line of a licence file or the licence field of package.json, if the target holds one at its root. */
export function findLicence(source: Source): string | null {
  const root = source.entries.filter((entry) => entry.type === 'file' && !entry.path.includes('/'));
  const file = root.find((entry) => /^(LICENSE|LICENCE|COPYING)(\.[\w-]+)?$/i.test(entry.path));
  if (file && !file.skip) {
    const text = source.read(file.path, 4096).toString('utf8');
    const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
    if (line) return line.slice(0, 120);
  }
  const pkg = root.find((entry) => entry.path === 'package.json');
  if (pkg && !pkg.skip) {
    try {
      const license = (JSON.parse(source.read(pkg.path, 1024 * 1024).toString('utf8')) as { license?: unknown }).license;
      if (typeof license === 'string' && license.trim()) return license.trim().slice(0, 120);
    } catch {
      // A package.json that will not parse gives no licence; the refusal below says so.
    }
  }
  return null;
}

/** The app.asar files inside a folder target (an .app bundle, for example), at most three. */
function nestedAsars(source: Source): string[] {
  return source.entries
    .filter((entry) => entry.type === 'file' && /(^|\/)app\.asar$/.test(entry.path) && !entry.skip)
    .map((entry) => entry.path)
    .slice(0, 3);
}

/** The licence declared inside a nested app.asar, when the outer target has none of its own. */
function findNestedLicence(source: Source, root: string): string | null {
  for (const asar of nestedAsars(source)) {
    const nested = asarSource(path.join(root, asar));
    try {
      const licence = findLicence(nested);
      if (licence) return licence;
    } catch {
      // An unreadable nested archive gives no licence; the refusal below says so.
    } finally {
      nested.close();
    }
  }
  return null;
}

/**
 * Every source a study reads: the target itself, then each app.asar inside it, as if opened directly. Each comes
 * with the prefix its paths carry in findings, such as `Contents/Resources/app.asar/`.
 */
export function sourcesOf(record: Pick<TargetRecord, 'path' | 'kind'>, limits: ReadLimits = DEFAULT_LIMITS): Array<{ prefix: string; source: Source }> {
  const outer = sourceFor(record, limits);
  const parts: Array<{ prefix: string; source: Source }> = [{ prefix: '', source: outer }];
  if (record.kind !== 'app_bundle' && record.kind !== 'folder' && record.kind !== 'repo' && record.kind !== 'web_bundle' && record.kind !== 'package') return parts;
  for (const asar of nestedAsars(outer)) {
    try {
      parts.push({ prefix: `${asar}/`, source: asarSource(path.join(record.path, asar), limits) });
    } catch {
      // An archive that cannot be opened is listed as skipped by the reader; the trace leaves it out.
    }
  }
  return parts;
}

export function targetIdFor(absPath: string): string {
  return `t_${createHash('sha256').update(path.resolve(absPath)).digest('hex').slice(0, 12)}`;
}

function targetFile(id: string): string {
  return path.join(reverseDir(), 'targets', `${id}.json`);
}

export function loadTarget(id: string): TargetRecord | null {
  if (!/^t_[0-9a-f]{12}$/.test(id)) return null;
  const file = targetFile(id);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as TargetRecord;
}

function saveTarget(record: TargetRecord): void {
  const dir = path.join(reverseDir(), 'targets');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${targetFile(record.id)}.tmp`;
  writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
  renameSync(tmp, targetFile(record.id));
}

export type OpenResult = { ok: true; record: TargetRecord } | { ok: false; message: string };

/**
 * Records who may study a target, after checking the right the person gave. Nothing is read beyond the
 * kind, the licence line (open_source) and the person's words (authorised). A target with no declared right
 * is never opened, so every later tool refuses it.
 */
export async function openTarget(input: { absPath: string; right: string; words?: string }): Promise<OpenResult> {
  const right = input.right as Right;
  if (!['own', 'open_source', 'authorised'].includes(right)) {
    return { ok: false, message: 'reverse_open needs right: "own" (their product), "open_source" (a licence is in the target) or "authorised" (their own words). Ask the person which one applies.' };
  }
  let stat;
  try {
    stat = statSync(input.absPath);
  } catch {
    return { ok: false, message: `reverse_open: ${input.absPath} does not exist.` };
  }
  if (!stat.isDirectory() && !stat.isFile()) return { ok: false, message: 'reverse_open: only a file or a folder can be opened.' };
  const kind = await classifyTarget(input.absPath);
  if (kind === 'unknown') return { ok: false, message: 'reverse_open: the file type is not one Codoptic can read (it looks at the bytes, not the name). Nothing was recorded.' };
  const record: TargetRecord = { id: targetIdFor(input.absPath), path: path.resolve(input.absPath), kind, right, declaredAt: new Date().toISOString() };
  if (right === 'open_source') {
    const source = sourceFor(record);
    try {
      // The licence is the app's own: at the root, or in its app.asar (an .app or a folder that ships one).
      const licence = findLicence(source) ?? findNestedLicence(source, record.path);
      if (!licence) return { ok: false, message: 'reverse_open: no licence was found in the target (no LICENSE file at its root, no license field in package.json). Ask the person for the licence, or use right "authorised" with their words.' };
      if (!OPEN_LICENCE.test(licence)) return { ok: false, message: `reverse_open: the licence found ("${licence}") is not recognised as open source. Use right "authorised" with the person's words, or check the licence with them.` };
      record.licence = licence;
    } finally {
      source.close();
    }
  }
  if (right === 'authorised') {
    const words = (input.words ?? '').trim();
    if (words.length < 10) return { ok: false, message: 'reverse_open: right "authorised" needs the person\'s own words saying why they may study this target. Ask them.' };
    record.words = redactSecretText(words).slice(0, 500);
  }
  saveTarget(record);
  return { ok: true, record };
}

/** The consent line shown with every answer: who said so, and on what basis. */
export function consentLine(record: TargetRecord): string {
  if (record.right === 'own') return 'Right: the person says it is their own product (self-declared).';
  if (record.right === 'open_source') return `Right: open source, licence found in the target: "${record.licence}".`;
  return `Right: authorised, in the person's words: "${record.words}".`;
}

export function assertTargetRecord(id: string): TargetRecord {
  const record = loadTarget(id);
  if (!record) throw new ReverseRefusal(`no target "${id}". Open it first with reverse_open, which needs the person's right: own, open_source (a licence in the target) or authorised (their words).`);
  return record;
}
