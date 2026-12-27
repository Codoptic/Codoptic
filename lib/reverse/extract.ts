import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_LIMITS, isLibraryPath, safeMemberPath, type ReadLimits } from './limits';
import { readCss, readHtml } from './readers/web';
import { readJs } from './readers/js';
import { readHar } from './readers/har';
import { readPlist } from './readers/plist';
import { readSqlite } from './readers/sqlite';
import { readPackageJson, readPackageLock, readYarnLock } from './readers/manifest';
import { addFact, newScan, ReverseRefusal, skip, spend, type Scan } from './scan';
import { readBounded, type Source } from './sources';
import { sourceFor, type TargetRecord } from './target';

const TEXT_SCAN_MAX = 1024 * 1024;
const FOLDER_KINDS = new Set(['folder', 'repo', 'package', 'app_bundle', 'web_bundle']);
/** Reads one member by its name and bytes and records what it shows. Refusals name the member and move on. */
function readMember(scan: Scan, name: string, bytes: Buffer, sibling: (from: string, url: string) => string | null): void {
  const lower = name.toLowerCase();
  const base = lower.split('/').pop() ?? lower;
  const head = bytes.subarray(0, 64).toString('latin1');
  const text = bytes.subarray(0, 4096).includes(0) ? null : bytes.toString('utf8');
  if (head.startsWith('SQLite format 3\0')) return readSqlite(scan, name, bytes);
  if (head.startsWith('bplist00') || (base.endsWith('.plist') && text !== null)) return readPlist(scan, name, bytes);
  if (text === null) return;
  if (base.endsWith('.har') || (/^\s*\{/.test(text) && /"log"\s*:/.test(text.slice(0, 4096)) && /"entries"\s*:/.test(text))) return readHar(scan, name, text);
  if (base === 'package.json') return readPackageJson(scan, name, text);
  if (base === 'package-lock.json') return readPackageLock(scan, name, text);
  if (base === 'yarn.lock') return readYarnLock(scan, name, text);
  if (/\.(c|m)?jsx?$/.test(lower)) return readJs(scan, name, text, (url) => sibling(name, url));
  if (/\.(html?|xhtml)$/.test(lower)) return readHtml(scan, name, text);
  if (lower.endsWith('.css')) return readCss(scan, name, text);
}

/**
 * Reads every member of a source. The app's own code comes first; libraries give a summary only. A nested
 * .asar inside a folder tree (an .app bundle, for example) is opened as if it had been given directly, with
 * paths such as `Contents/Resources/app.asar/dist/main.js`.
 */
/** Entries read between two progress reports while a target is read. */
const PROGRESS_EVERY = 500;

function readSource(scan: Scan, source: Source, prefix: string, folderRoot: string | null, progress?: (message: string) => void): void {
  const limits = scan.limits;
  const names = new Set(source.entries.map((entry) => entry.path));
  const sibling = (from: string, url: string): string | null => {
    const clean = url.split(/[?#]/)[0] ?? '';
    const target = safeMemberPath(path.posix.join(path.posix.dirname(from), clean));
    if (!target || !names.has(target) || source.entries.find((e) => e.path === target)?.type !== 'file') return null;
    try {
      return source.read(target, TEXT_SCAN_MAX).toString('utf8');
    } catch {
      return null;
    }
  };
  // App code before libraries, so a budget that runs out cuts libraries, never the app.
  const ordered = source.entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => Number(isLibraryPath(a.entry.path)) - Number(isLibraryPath(b.entry.path)) || a.index - b.index)
    .map((item) => item.entry);
  // The sources already bound the list: app members to maxMembers, library summaries to their own limit.
  progress?.(`Reading ${prefix || 'the target'}: ${ordered.length} entries`);
  let seen = 0;
  for (const entry of ordered) {
    seen += 1;
    if (seen % PROGRESS_EVERY === 0) progress?.(`Read ${seen} of ${ordered.length} entries in ${prefix || 'the target'}`);
    const where = `${prefix}${entry.path}`;
    const library = isLibraryPath(entry.path);
    if (entry.type === 'dir') {
      if (entry.skip) skip(scan, where, entry.skip);
      continue;
    }
    if (!library)
      scan.members.push({ path: where, size: entry.size });
    if (!library) addFact(scan, { kind: 'member', where, text: `${where} (${entry.size} bytes)`, key: where, value: String(entry.size), how: 'member list' });
    if (entry.skip) {
      skip(scan, where, entry.skip);
      continue;
    }
    if (library) {
      // Only a library's package.json is read, and only for its name and version.
      if (entry.size <= TEXT_SCAN_MAX) {
        try {
          const bytes = source.read(entry.path, TEXT_SCAN_MAX);
          spend(scan, bytes.length);
          readPackageJson(scan, where, bytes.toString('utf8'), true);
        } catch (error) {
          if (error instanceof ReverseRefusal) skip(scan, where, error.message);
        }
      }
      continue;
    }
    if (scan.bytesLeft <= 0) {
      scan.notes.push('the run read limit was reached; the rest was listed but not read');
      break;
    }
    try {
      // A nested archive is opened before the size check: an app.asar is often larger than a single file may be read.
      if (folderRoot !== null && entry.path.endsWith('.asar')) {
        readNestedAsar(scan, folderRoot, entry.path, where, progress);
        continue;
      }
      if (entry.size > limits.maxFileBytes) {
        skip(scan, where, `larger than the ${Math.round(limits.maxFileBytes / 1024 / 1024)} MB limit for one file`);
        continue;
      }
      const bytes = source.read(entry.path, limits.maxFileBytes);
      spend(scan, bytes.length);
      readMember(scan, where, bytes, sibling);
    } catch (error) {
      if (error instanceof ReverseRefusal) skip(scan, where, error.message);
      else skip(scan, where, 'could not be read as a known format');
    }
  }
}

function readNestedAsar(scan: Scan, root: string, memberPath: string, where: string, progress?: (message: string) => void): void {
  const safe = safeMemberPath(memberPath);
  if (!safe) return skip(scan, where, 'path escapes the target, not read');
  const file = path.join(root, safe);
  if (!existsSync(file) || !lstatSync(file).isFile()) return;
  const nestedSource = sourceFor({ path: file, kind: 'asar' }, scan.limits);
  try {
    readSource(scan, nestedSource, `${where}/`, null, progress);
  } catch (error) {
    skip(scan, where, error instanceof ReverseRefusal ? error.message : 'the nested archive could not be read');
  } finally {
    nestedSource.close();
  }
}

/** Everything a target shows, read within the limits. The result is not stored here; callers cache or record it. */
export function extractTarget(record: TargetRecord, limits: ReadLimits = DEFAULT_LIMITS, progress?: (message: string) => void): Scan {
  const scan = newScan(limits);
  try {
    const source = sourceFor(record, limits);
    try {
      readSource(scan, source, '', FOLDER_KINDS.has(record.kind) ? path.resolve(record.path) : null, progress);
    } finally {
      source.close();
    }
  } catch (error) {
    if (error instanceof ReverseRefusal) scan.notes.push(`the target could not be read: ${error.message}`);
    else throw error;
  }
  return scan;
}

/** Reads one text member of a target in full, within the per-file limit. */
export function readTargetText(record: TargetRecord, memberPath: string, limits: ReadLimits = DEFAULT_LIMITS): string {
  if (FOLDER_KINDS.has(record.kind)) {
    const safe = safeMemberPath(memberPath);
    if (!safe) throw new ReverseRefusal(`${memberPath} is not a member of this target`);
    return readBounded(path.join(path.resolve(record.path), safe), limits.maxFileBytes, safe).toString('utf8');
  }
  const source = sourceFor(record, limits);
  try {
    return source.read(memberPath, limits.maxFileBytes).toString('utf8');
  } finally {
    source.close();
  }
}
