import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecretText } from '@/lib/security/secrets';

/**
 * Each background job's output, saved beside the job records so the start of a long job survives a restart. The file is
 * cut back to its newest part when it passes the limit, so it stays bounded however much a job prints.
 */
const LOG_MAX_BYTES = 256_000;
const LOG_KEEP_BYTES = 128_000;

function stateBase(): string {
  return process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
}

export function jobLogPath(jobId: string): string {
  return path.join(stateBase(), 'jobs', 'output', `${jobId.replace(/[^A-Za-z0-9_.-]/g, '_')}.log`);
}

/** Appends a chunk of a job's output. Written redacted, and a failed write never stops the job. */
export function appendJobLog(jobId: string, chunk: string): void {
  // Tests write nothing unless CODOPTIC_STATE_DIR names a temporary folder, as the job records do.
  if (process.env.VITEST && !process.env.CODOPTIC_STATE_DIR) return;
  const file = jobLogPath(jobId);
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, redactSecretText(chunk), { mode: 0o600 });
    if (statSync(file).size > LOG_MAX_BYTES) {
      const kept = readFileSync(file).subarray(-LOG_KEEP_BYTES);
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, kept, { mode: 0o600 });
      renameSync(temp, file);
    }
  } catch {
    /* The saved log is a copy of what the job printed; the live output is unaffected. */
  }
}

/** The newest characters a job saved, or null when nothing was saved. */
export function readJobLogTail(jobId: string, maxChars: number): string | null {
  try {
    return readFileSync(jobLogPath(jobId), 'utf8').slice(-maxChars);
  } catch {
    return null;
  }
}

export function removeJobLog(jobId: string): void {
  try {
    unlinkSync(jobLogPath(jobId));
  } catch {
    /* none was saved */
  }
}
