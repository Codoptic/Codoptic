import path from 'node:path';
import { processShared } from '@/lib/processShared';
import type { ImportScanState, ImportSourceId } from '../types';
import { importHome } from './home';
import { cachedFiles, dropFiles, enabledSources, markStale, recordScan, replaceFile, resolveParents, sourceMeta } from './store';
import { hashName, sourceById, type SourceDefinition } from './sources';

/**
 * Reads the enabled sources' logs into the imported record. It runs in the background: a page never waits for it. A file whose
 * size and modification time have not changed since the last scan is skipped, so a rescan reads only what changed.
 */

export interface ScanJob {
  sources: string[];
  source: string | null;
  full: boolean;
  startedAt: number;
  filesTotal: number;
  filesDone: number;
}

interface Shared {
  job: ScanJob | null;
  queued: boolean;
}

const shared = processShared('analytics.import.job', (): Shared => ({ job: null, queued: false }));

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The progress of a source right now: a scan that is running, one that is waiting, or the last one's figures. */
export function scanState(source: ImportSourceId): ImportScanState {
  const meta = sourceMeta(source);
  const base: ImportScanState = {
    status: 'idle',
    filesDone: 0,
    filesTotal: 0,
    ...(meta.lastScanAt === null ? {} : { lastScanAt: meta.lastScanAt, lastScanMs: meta.lastScanMs ?? undefined, lastFilesRead: meta.lastFilesRead ?? undefined, lastFilesCached: meta.lastFilesCached ?? undefined }),
    ...(meta.lastError ? { lastError: meta.lastError } : {}),
  };
  const job = shared.job;
  if (job && job.source === source) return { ...base, status: 'scanning', filesDone: job.filesDone, filesTotal: job.filesTotal, startedAt: job.startedAt };
  if (job === null && shared.queued) return { ...base, status: 'queued' };
  return base;
}

export const scanBusy = (): boolean => shared.job !== null || shared.queued;

export interface ScanOutcome {
  source: ImportSourceId;
  filesRead: number;
  filesCached: number;
  filesFailed: number;
  rowsAdded: number;
  ms: number;
  stopped: boolean;
}

/** Scans one source. A file that cannot be read is counted and left to be tried again next time. */
export async function scanSource(def: SourceDefinition, home: string, job?: ScanJob): Promise<ScanOutcome> {
  const started = Date.now();
  const outcome: ScanOutcome = { source: def.id, filesRead: 0, filesCached: 0, filesFailed: 0, rowsAdded: 0, ms: 0, stopped: false };
  let error: string | null = null;
  try {
    const files = await def.find(home);
    const keys = new Map(files.map((file) => [hashName(path.relative(home, file.path)), file] as const));
    if (job) job.filesTotal = files.length;
    const cached = cachedFiles(def.id);
    const gone = [...cached.keys()].filter((key) => !keys.has(key));
    // A reply in a file that went may also be in one that stays, so the others are read again. The old rows stay until then.
    const rereading = Boolean(def.sharedReplies) && gone.length > 0;
    if (!rereading) dropFiles(def.id, new Set(keys.keys()));
    for (const [key, file] of keys) {
      if (!sourceMeta(def.id).enabled) {
        outcome.stopped = true;
        break;
      }
      const before = cached.get(key);
      if (!rereading && before && before.size === file.size && before.mtimeMs === file.mtimeMs) {
        outcome.filesCached++;
      } else {
        try {
          const { rows, children } = await def.parse(file, home);
          if (!replaceFile(def.id, key, file.size, file.mtimeMs, rows, { growing: def.growing, children, gone: rereading ? gone : [] })) {
            outcome.stopped = true;
            break;
          }
          outcome.filesRead++;
          outcome.rowsAdded += rows.length;
        } catch {
          outcome.filesFailed++;
          markStale(def.id, key);
        }
      }
      if (job) job.filesDone++;
      await yieldNow();
    }
    if (rereading && !outcome.stopped) dropFiles(def.id, new Set(keys.keys()));
    if (def.id === 'cursor' || def.id === 'grok') resolveParents();
    if (outcome.filesFailed) error = `${outcome.filesFailed} file(s) could not be read and will be tried again`;
  } catch (caught) {
    error = caught instanceof Error ? caught.message : 'The scan failed.';
  }
  outcome.ms = Date.now() - started;
  if (!outcome.stopped) recordScan(def.id, { at: Date.now(), ms: outcome.ms, read: outcome.filesRead, cached: outcome.filesCached, error });
  return outcome;
}

/**
 * Starts a background scan of the given sources (default: every source that is on). Returns at once. A scan already running is not
 * doubled: the request is answered with `started: false`.
 */
export function startScan(request: { sources?: string[]; full?: boolean } = {}): { started: boolean; sources: string[] } {
  const wanted = (request.sources ?? enabledSources()).filter((id) => sourceById(id) && sourceMeta(id).enabled);
  if (scanBusy() || wanted.length === 0) return { started: false, sources: wanted };
  shared.queued = true;
  void runQueued(wanted, Boolean(request.full));
  return { started: true, sources: wanted };
}

async function runQueued(sources: string[], full: boolean): Promise<void> {
  const home = importHome();
  const job: ScanJob = { sources, source: null, full, startedAt: Date.now(), filesTotal: 0, filesDone: 0 };
  shared.job = job;
  shared.queued = false;
  try {
    for (const id of sources) {
      const def = sourceById(id);
      if (!def || !sourceMeta(id).enabled) continue;
      job.source = id;
      job.filesDone = 0;
      job.filesTotal = 0;
      if (full) markStale(id);
      await scanSource(def, home, job);
    }
  } catch (error) {
    console.error('[usage] an import scan did not finish', error instanceof Error ? error.message : 'failed');
  } finally {
    shared.job = null;
  }
}

/** Scans now and waits for the result. Used by tests and the one-off check. */
export async function scanNow(sources: string[] = enabledSources(), home = importHome()): Promise<ScanOutcome[]> {
  const out: ScanOutcome[] = [];
  for (const id of sources) {
    const def = sourceById(id);
    if (def && sourceMeta(id).enabled) out.push(await scanSource(def, home));
  }
  return out;
}
