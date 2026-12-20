import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { safeReadTextFile } from '../repoMap';
import { languageForPath } from './languages';
import { extractTags, MAX_PARSE_BYTES, type FileTags } from './tags';

/**
 * The tags of every source file in a project, kept between calls and between runs.
 *
 * Each file's tags are stored with its modification time and size, so only a file that changed is read again. The
 * file lives in the project's state folder, outside the repository. A refresh works for a time budget and reports how
 * far it got, so a very large project is indexed over a few calls instead of stalling one.
 */
interface Entry {
  m: number;
  s: number;
  t: FileTags;
}

interface Stored {
  version: 1;
  files: Record<string, Entry>;
}

const VERSION = 1;
const STAT_BATCH = 64;

export interface IndexSnapshot {
  tags: Map<string, FileTags>;
  /** Source files in a supported language. */
  total: number;
  /** How many of them are indexed. */
  indexed: number;
  /** Files skipped because they are too large or could not be read. */
  skipped: number;
  /** Files that changed but were not read again because time ran out; their entries are from before the change. */
  stale: number;
}

const memory = new Map<string, Map<string, Entry>>();
const queues = new Map<string, Promise<unknown>>();

function storePath(root: string): string {
  return projectStatePath(root, 'symbols', 'tags.json');
}

function validEntry(entry: unknown): entry is Entry {
  if (!entry || typeof entry !== 'object') return false;
  const { m, s, t } = entry as Partial<Entry>;
  if (typeof m !== 'number' || typeof s !== 'number' || !t || typeof t !== 'object') return false;
  if (!Array.isArray(t.defs) || !t.refs || typeof t.refs !== 'object' || Array.isArray(t.refs)) return false;
  return t.defs.every((def) => def && typeof def.name === 'string' && typeof def.kind === 'string' && typeof def.line === 'number' && typeof def.signature === 'string');
}

async function load(root: string): Promise<Map<string, Entry>> {
  const cached = memory.get(root);
  if (cached) return cached;
  let entries = new Map<string, Entry>();
  try {
    const raw = JSON.parse(await fs.readFile(storePath(root), 'utf8')) as Stored;
    // Valid JSON can still be wrong (an entry cut short, or from a different shape). Such an entry is dropped, so the file is read
    // again, instead of failing the ranking until the file changes (QA pass 1 L7).
    if (raw.version === VERSION && raw.files && typeof raw.files === 'object') entries = new Map(Object.entries(raw.files).filter(([, entry]) => validEntry(entry)));
  } catch {
    // First run for this project, or an unreadable file: index from scratch.
  }
  memory.set(root, entries);
  return entries;
}

async function save(root: string, entries: Map<string, Entry>): Promise<void> {
  const file = storePath(root);
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    const body: Stored = { version: VERSION, files: Object.fromEntries(entries) };
    await fs.writeFile(temp, JSON.stringify(body), { mode: 0o600 });
    await fs.rename(temp, file);
  } catch {
    // The index still works from memory; it is rebuilt next time.
  }
}

/** Forget a project's in-memory index (tests, and a project that was removed). */
export function dropIndexMemory(root?: string): void {
  if (root) memory.delete(root);
  else memory.clear();
}

export function refreshIndex(root: string, listedFiles: string[], options: { timeBudgetMs?: number } = {}): Promise<IndexSnapshot> {
  const previous = queues.get(root) ?? Promise.resolve();
  const run = previous.then(() => refresh(root, listedFiles, options), () => refresh(root, listedFiles, options));
  queues.set(root, run.catch(() => undefined));
  return run;
}

async function refresh(root: string, listedFiles: string[], options: { timeBudgetMs?: number }): Promise<IndexSnapshot> {
  const deadline = Date.now() + (options.timeBudgetMs ?? 8_000);
  const entries = await load(root);
  const sources = listedFiles.filter((file) => languageForPath(file));
  const present = new Set(sources);
  let changed = false;
  for (const known of [...entries.keys()]) {
    if (!present.has(known)) {
      entries.delete(known);
      changed = true;
    }
  }
  // Find what changed first: a stat is cheap, a parse is not.
  const stale: Array<{ file: string; m: number; s: number }> = [];
  let skipped = 0;
  for (let index = 0; index < sources.length; index += STAT_BATCH) {
    const batch = sources.slice(index, index + STAT_BATCH);
    const stats = await Promise.all(batch.map((file) => fs.stat(path.join(root, file)).catch(() => null)));
    batch.forEach((file, position) => {
      const stat = stats[position];
      if (!stat || !stat.isFile()) {
        // Gone since the listing was made.
        if (entries.delete(batch[position]!)) changed = true;
        return;
      }
      if (stat.size > MAX_PARSE_BYTES) {
        skipped += 1;
        if (entries.delete(file)) changed = true;
        return;
      }
      const known = entries.get(file);
      if (!known || known.m !== Math.floor(stat.mtimeMs) || known.s !== stat.size) stale.push({ file, m: Math.floor(stat.mtimeMs), s: stat.size });
    });
  }
  let notReread = 0;
  for (const item of stale) {
    if (Date.now() > deadline) {
      // An entry that exists is out of date (a file never indexed simply is not counted as indexed).
      if (entries.has(item.file)) notReread += 1;
      continue;
    }
    const text = await safeReadTextFile(root, item.file);
    const tags = text === null ? null : await extractTags(item.file, text);
    if (!tags) {
      skipped += 1;
      // Remember the failure for this version of the file so it is not retried on every call.
      entries.set(item.file, { m: item.m, s: item.s, t: { defs: [], refs: {} } });
    } else entries.set(item.file, { m: item.m, s: item.s, t: tags });
    changed = true;
  }
  if (changed) await save(root, entries);
  const tags = new Map<string, FileTags>();
  for (const file of sources) {
    const entry = entries.get(file);
    if (entry) tags.set(file, entry.t);
  }
  const total = sources.length - skipped;
  return { tags, total: Math.max(total, tags.size), indexed: tags.size, skipped, stale: notReread };
}
