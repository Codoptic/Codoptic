/**
 * Runs the versions of a job one after another. Each version is a copy of the design that the design model works on; the
 * original is not touched here. Stop ends the run in progress and starts no more; finished versions stay. A job that is
 * asked to go on runs the versions that are not done, and does not make a finished one again.
 *
 * Two things are never counted as a failed version: a model that is not answering (the run waits, tries again a few times,
 * then pauses with its versions waiting, so Go on picks them up), and a disk that is full (the run pauses before any copy is
 * made, and says so in words).
 */
import type { Design } from '../types';
import { directionNames, directionPrompt } from './directions';
import { newJobId, type VersionsJob } from './job';

/** Waits before each new try of a version whose model did not answer. Short, so an outage of a few seconds is not noticed. */
export const OUTAGE_WAITS_MS = [2000, 8000, 20000] as const;
export const OUTAGE_WORDS = 'The model is not answering. Nothing is lost: press Go on when it is back.';

export interface RunDeps {
  /** A copy of the design, with a new id. */
  duplicate(designId: string): Promise<Pick<Design, 'id'>>;
  /** Removes a copy for good. */
  discard(copyId: string): Promise<unknown>;
  /** One turn of the design model on a copy. `ok` means it finished; `steps` counts its model steps. `outage` means the model did not answer. */
  turn(copyId: string, prompt: string, signal: AbortSignal): Promise<{ ok: boolean; steps: number; text?: string; outage?: boolean }>;
  /** Whether the copy differs from the design it was made from. A turn that changed nothing is not a version. */
  changed?(designId: string, copyId: string, boardId: string | undefined): Promise<boolean>;
  /** Saves the job. Called after every change of state, so a restart sees what finished. */
  save(job: VersionsJob): Promise<void>;
  /** Words that stop the run before a copy is made (a full disk), or null when there is room. */
  checkSpace?(designId: string): Promise<string | null>;
  /** Waits before a new try. A test replaces it with nothing. */
  wait?(ms: number): Promise<void>;
  now?(): number;
}

const live = new Map<string, { controller: AbortController; work: Promise<VersionsJob> }>();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** True while a job is running for this design in this process. */
export function isRunning(designId: string): boolean {
  return live.has(designId);
}

/** Stops the job running for this design. Returns false when none runs. */
export function stopJob(designId: string): boolean {
  const run = live.get(designId);
  if (!run) return false;
  run.controller.abort();
  return true;
}

export interface StartInput {
  designId: string;
  baseRevision: number;
  request: string;
  count: number;
  boardId?: string;
  /** Names the person gave; the rest come from the fixed list. */
  names?: string[];
}

/** A new job with one waiting version per direction. Nothing runs yet. */
export function newJob(input: StartInput, now = Date.now()): VersionsJob {
  const names = directionNames(input.count, input.names, input.request);
  return {
    id: newJobId(),
    designId: input.designId,
    ...(input.boardId ? { boardId: input.boardId } : {}),
    baseRevision: input.baseRevision,
    request: input.request,
    state: 'stopped',
    createdAt: now,
    versions: names.map((name, i) => ({ n: i + 1, name, status: 'waiting' as const })),
  };
}

/** Runs every version of the job that is not done yet. Resolves when the job stops, finishes, pauses or is stopped. */
export async function runJob(job: VersionsJob, deps: RunDeps): Promise<VersionsJob> {
  if (live.has(job.designId)) throw new Error('A set of versions is already being made for this design.');
  const controller = new AbortController();
  const now = deps.now ?? Date.now;
  const wait = deps.wait ?? sleep;
  const work = (async () => {
    job.state = 'running';
    job.pid = process.pid;
    job.note = undefined;
    await deps.save(job);
    let paused = false;
    for (const version of job.versions) {
      if (controller.signal.aborted || paused) break;
      if (version.status === 'done') continue;
      // A partial copy from an earlier run is not reused: the version starts again from the design.
      if (version.copyId) {
        await deps.discard(version.copyId).catch(() => undefined);
        version.copyId = undefined;
      }
      const low = deps.checkSpace ? await deps.checkSpace(job.designId) : null;
      if (low) {
        job.note = low;
        version.status = 'waiting';
        paused = true;
        break;
      }
      const started = now();
      version.status = 'running';
      version.error = undefined;
      await deps.save(job);
      let stoppedHere = false;
      let outage = false;
      let attempt = 0;
      for (;;) {
        let outcome: { ok: boolean; steps: number; text?: string; outage?: boolean } | null = null;
        try {
          const copy = await deps.duplicate(job.designId);
          version.copyId = copy.id;
          await deps.save(job);
          outcome = await deps.turn(copy.id, directionPrompt(version.name, job.request), controller.signal);
        } catch (error) {
          if (controller.signal.aborted) stoppedHere = true;
          else if (isNoSpace(error)) {
            job.note = 'This Mac is low on disk space. Free some space, then press Go on. Nothing was changed.';
            version.status = 'waiting';
            paused = true;
            break;
          } else {
            version.status = 'failed';
            version.error = error instanceof Error ? error.message : 'The run did not finish.';
          }
        }
        if (stoppedHere || paused || version.status === 'failed') break;
        if (controller.signal.aborted) {
          stoppedHere = true;
          break;
        }
        if (outcome?.ok) {
          const differs = deps.changed ? await deps.changed(job.designId, version.copyId!, job.boardId) : true;
          version.status = differs ? 'done' : 'same';
          version.ms = now() - started;
          break;
        }
        if (outcome?.outage) {
          // The model did not answer: try again after a short wait, then pause with this version waiting (not failed).
          if (attempt < OUTAGE_WAITS_MS.length) {
            await wait(OUTAGE_WAITS_MS[attempt]!);
            attempt += 1;
            if (version.copyId) await deps.discard(version.copyId).catch(() => undefined);
            version.copyId = undefined;
            if (controller.signal.aborted) {
              stoppedHere = true;
              break;
            }
            continue;
          }
          outage = true;
          break;
        }
        version.status = 'failed';
        version.error = outcome?.text ?? 'The run did not finish.';
        break;
      }
      if (outage) {
        job.note = OUTAGE_WORDS;
        version.status = 'waiting';
        if (version.copyId) await deps.discard(version.copyId).catch(() => undefined);
        version.copyId = undefined;
        paused = true;
      }
      if (stoppedHere) {
        // The version that was cut short is not kept: its copy is deleted and the version waits as stopped.
        version.status = 'stopped';
        if (version.copyId) await deps.discard(version.copyId).catch(() => undefined);
        version.copyId = undefined;
      }
      await deps.save(job);
      if (stoppedHere) break;
    }
    job.state = controller.signal.aborted || paused ? 'stopped' : 'done';
    job.pid = undefined;
    await deps.save(job);
    return job;
  })();
  live.set(job.designId, { controller, work });
  try {
    return await work;
  } finally {
    live.delete(job.designId);
  }
}

function isNoSpace(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC';
}
