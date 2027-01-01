/**
 * Removing versions. A version is a copy made for comparing; nothing in it is the person's design until it is kept. So a
 * discarded version, or one kept as a design of its own, is deleted from disk, not moved to the trash. A version that is
 * more than 30 days old goes by itself, at start-up and when the list of designs is read, and never while a job runs.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DESIGN_ID, designsRoot } from '../store';
import { VERSION_MARKER, readJob, jobFile } from './job';
import { isRunning } from './run';

export const KEEP_VERSION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes one version copy. Refuses anything that is not marked as a version, so a design of the person's is never removed here. */
export async function deleteVersionCopy(copyId: string): Promise<boolean> {
  if (!DESIGN_ID.test(copyId)) return false;
  const dir = path.join(designsRoot(), copyId);
  const marked = await fs.stat(path.join(dir, VERSION_MARKER)).then(() => true, () => false);
  if (!marked) return false;
  await fs.rm(dir, { recursive: true, force: true });
  return true;
}

/** Removes the version copies of a design that are older than 30 days, and its job when the job is that old. Returns how many copies went. */
export async function sweepOldVersions(now = Date.now()): Promise<number> {
  let names: string[] = [];
  try {
    names = await fs.readdir(designsRoot());
  } catch {
    return 0;
  }
  const cutoff = now - KEEP_VERSION_DAYS * DAY_MS;
  let removed = 0;
  for (const name of names) {
    if (!DESIGN_ID.test(name)) continue;
    const dir = path.join(designsRoot(), name);
    const raw = await fs.readFile(path.join(dir, VERSION_MARKER), 'utf8').catch(() => null);
    if (raw !== null) {
      // A version copy: its own age decides, and its original's job must not be running.
      let at = Number.NaN;
      let of = '';
      try {
        const parsed = JSON.parse(raw) as { of?: unknown; at?: unknown };
        if (typeof parsed.at === 'number') at = parsed.at;
        of = typeof parsed.of === 'string' ? parsed.of : '';
      } catch {
        // Unreadable, or being written right now.
      }
      // An age that is not known is not "old": the copy stays.
      if (!Number.isFinite(at)) continue;
      if (at > cutoff || isRunning(of)) continue;
      if (await jobRunning(of)) continue;
      if (await deleteVersionCopy(name)) removed += 1;
      continue;
    }
    // A design with a job: an old job that is not running goes too.
    if (isRunning(name)) continue;
    const job = await readJob(name, false).catch(() => null);
    if (!job || job.createdAt > cutoff || job.state === 'running') continue;
    await fs.rm(jobFile(name), { force: true }).catch(() => undefined);
  }
  return removed;
}

async function jobRunning(designId: string): Promise<boolean> {
  if (!DESIGN_ID.test(designId)) return false;
  const raw = await fs.readFile(jobFile(designId), 'utf8').catch(() => null);
  if (raw === null) return false;
  try {
    return (JSON.parse(raw) as { state?: unknown }).state === 'running';
  } catch {
    return false;
  }
}
