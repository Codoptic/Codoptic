import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { DEFAULT_LIMITS, reverseDir, type ReadLimits } from './limits';
import type { Scan } from './scan';
import type { TargetRecord } from './target';
import type { ReadPart, TraceResult } from './trace';

/** Bump when a reader changes what it records, so cached scans from older code are not reused. */
export const READER_VERSION = '5';
const CHILD_TIMEOUT_MS = 15 * 60_000;
const MAX_WALK = 200_000;

/**
 * The reader runs in a child process, so a large app never blocks the server's event loop. The child is this
 * repository's lib/reverse/childProcess.ts, started with tsx (a dev dependency, present wherever the repo is
 * installed). CODOPTIC_REVERSE_CHILD overrides the path.
 */
function childScript(): string {
  return process.env.CODOPTIC_REVERSE_CHILD || path.join(/* turbopackIgnore: true */ process.cwd(), 'lib', 'reverse', 'childProcess.ts');
}

/**
 * Changes when anything the reader would see changes: the path, and for a folder every member's size and
 * modification time (node_modules and .git are not walked, as the reader does not read them). A cache keyed on
 * this cannot answer for a changed target.
 */
export function fingerprint(record: TargetRecord): string {
  const hash = createHash('sha256');
  hash.update(`${READER_VERSION}\n${path.resolve(record.path)}\n${record.kind}\n`);
  const stat = statSync(record.path);
  if (!stat.isDirectory()) {
    hash.update(`${stat.size}:${stat.mtimeMs}\n`);
    return hash.digest('hex');
  }
  const seen = { n: 0 };
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > DEFAULT_LIMITS.maxDepth || seen.n > MAX_WALK) return;
    for (const name of readdirSync(dir).sort()) {
      if (++seen.n > MAX_WALK) return;
      const abs = path.join(dir, name);
      const at = rel ? `${rel}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isDirectory()) {
        hash.update(`${at}/\n`);
        if (name !== '.git' && name !== 'node_modules') walk(abs, at, depth + 1);
      } else {
        hash.update(`${at}\0${st.size}\0${st.mtimeMs}\n`);
      }
    }
  };
  walk(path.resolve(record.path), '', 1);
  return hash.digest('hex');
}

function cacheFile(id: string): string {
  return path.join(reverseDir(), 'cache', `${id}.json`);
}

function readCache(id: string, fp: string): Scan | null {
  const file = cacheFile(id);
  if (!existsSync(file)) return null;
  try {
    const cached = JSON.parse(readFileSync(file, 'utf8')) as { fingerprint: string; scan: Scan };
    return cached.fingerprint === fp ? cached.scan : null;
  } catch {
    return null;
  }
}

function writeCache(id: string, fp: string, scan: Scan): void {
  const dir = path.join(reverseDir(), 'cache');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${cacheFile(id)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ fingerprint: fp, scan }), { mode: 0o600 });
  renameSync(tmp, cacheFile(id));
}

type Job = { task: 'scan'; record: TargetRecord; limits: ReadLimits } | { task: 'trace'; record: TargetRecord; term: string } | { task: 'read'; record: TargetRecord; file: string; near?: string; page?: number };

/** Runs one job in the child process. Stopping the signal, or the time limit, kills the child. */
function runChild<T>(job: Job, signal?: AbortSignal, onProgress?: (message: string) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // spawn, not fork: the production build tries to bundle what fork is given, and this script runs from the source folder.
    const child = spawn(process.execPath, ['--import', 'tsx', childScript()], {
      // The reader opens untrusted files, so it gets no keys.
      env: { ...scrubbedChildEnv(process.env), ...(process.env.CODOPTIC_STATE_DIR ? { CODOPTIC_STATE_DIR: process.env.CODOPTIC_STATE_DIR } : {}) },
      serialization: 'json',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-2000);
    });
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      action();
    };
    const onAbort = (): void => {
      child.kill('SIGKILL');
      finish(() => reject(new Error('the study was stopped')));
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new Error('the study ran past its time limit')));
    }, CHILD_TIMEOUT_MS);
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('message', (message: { ok?: boolean; result?: T; message?: string; progress?: string }) => {
      if (typeof message.progress === 'string') {
        onProgress?.(message.progress.slice(0, 200));
        return;
      }
      finish(() => (message.ok ? resolve(message.result as T) : reject(new Error(message.message ?? 'the reader failed'))));
    });
    child.on('error', (error) => finish(() => reject(error)));
    // A result sent just before exit can arrive after the exit event, so the failure waits a moment.
    child.on('exit', () => {
      setTimeout(() => {
        const last = stderr.trim().split('\n').pop();
        finish(() => reject(new Error(`the reader process ended without a result${last ? `: ${last}` : ''}`)));
      }, 200);
    });
    child.send(job);
  });
}

export interface ScanOutcome {
  scan: Scan;
  fromCache: boolean;
  ms: number;
}

const reading = processShared('reverse.reading', () => new Map<string, Promise<Scan>>());

/** The target's scan: from the cache when the fingerprint still matches, otherwise read in the child and cached. */
export async function scanTarget(record: TargetRecord, options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {}): Promise<ScanOutcome> {
  const started = Date.now();
  const fp = fingerprint(record);
  const cached = readCache(record.id, fp);
  if (cached) return { scan: cached, fromCache: true, ms: Date.now() - started };
  // Two questions about one app often come together: the second waits for the first one's read. A stopped read is started again.
  const key = `${record.id} ${fp}`;
  const shared = reading.get(key);
  let scan = shared ? await shared.catch(() => null) : null;
  if (!scan) {
    const own = runChild<Scan>({ task: 'scan', record, limits: DEFAULT_LIMITS }, options.signal, options.onProgress);
    reading.set(key, own);
    try {
      scan = await own;
      writeCache(record.id, fp, scan);
    } finally {
      if (reading.get(key) === own) reading.delete(key);
    }
  }
  return { scan, fromCache: false, ms: Date.now() - started };
}

/** A term's occurrences in the target's text, read in the child process. */
export function traceInChild(record: TargetRecord, term: string, signal?: AbortSignal): Promise<TraceResult> {
  return runChild<TraceResult>({ task: 'trace', record, term }, signal);
}

/** A section of one file inside the target, read in the child process. */
export function readInChild(record: TargetRecord, input: { file: string; near?: string; page?: number }, signal?: AbortSignal): Promise<ReadPart> {
  return runChild<ReadPart>({ task: 'read', record, ...input }, signal);
}
