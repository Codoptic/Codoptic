/**
 * Runs the versions of a job one after another. Each version is a copy of the design that the design model works on; the
 * original is not touched here. Stop ends the run in progress and starts no more; finished versions stay. A job that is
 * asked to go on runs the versions that are not done, and does not make a finished one again.
 */
import type { Design } from '../types';
import { directionNames, directionPrompt } from './directions';
import { newJobId, type VersionsJob } from './job';

export interface RunDeps {
  /** A copy of the design, with a new id. */
  duplicate(designId: string): Promise<Pick<Design, 'id'>>;
  /** Moves a copy to the trash. */
  discard(copyId: string): Promise<unknown>;
  /** One turn of the design model on a copy. `ok` means it finished; `steps` counts its model steps. */
  turn(copyId: string, prompt: string, signal: AbortSignal): Promise<{ ok: boolean; steps: number; text?: string }>;
  /** Whether the copy differs from the design it was made from. A turn that changed nothing is not a version. */
  changed?(designId: string, copyId: string, boardId: string | undefined): Promise<boolean>;
  /** Saves the job. Called after every change of state, so a restart sees what finished. */
  save(job: VersionsJob): Promise<void>;
  now?(): number;
}

const live = new Map<string, { controller: AbortController; work: Promise<VersionsJob> }>();

/** True while a job is running for this design. */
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
  const names = directionNames(input.count, input.names);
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

/** Runs every version of the job that is not done yet. Resolves when the job stops, finishes or is stopped. */
export async function runJob(job: VersionsJob, deps: RunDeps): Promise<VersionsJob> {
  if (live.has(job.designId)) throw new Error('A set of versions is already being made for this design.');
  const controller = new AbortController();
  const now = deps.now ?? Date.now;
  const work = (async () => {
    job.state = 'running';
    await deps.save(job);
    for (const version of job.versions) {
      if (controller.signal.aborted) break;
      if (version.status === 'done') continue;
      // A partial copy from an earlier run is not reused: the version starts again from the design.
      if (version.copyId) {
        await deps.discard(version.copyId).catch(() => undefined);
        version.copyId = undefined;
      }
      const started = now();
      version.status = 'running';
      version.error = undefined;
      await deps.save(job);
      let stoppedHere = false;
      try {
        const copy = await deps.duplicate(job.designId);
        version.copyId = copy.id;
        await deps.save(job);
        const outcome = await deps.turn(copy.id, directionPrompt(version.name, job.request), controller.signal);
        if (outcome.ok) {
          const differs = deps.changed ? await deps.changed(job.designId, copy.id, job.boardId) : true;
          version.status = differs ? 'done' : 'same';
          version.ms = now() - started;
        } else if (controller.signal.aborted) {
          stoppedHere = true;
        } else {
          version.status = 'failed';
          version.error = outcome.text ?? 'The run did not finish.';
        }
      } catch (error) {
        if (controller.signal.aborted) stoppedHere = true;
        else {
          version.status = 'failed';
          version.error = error instanceof Error ? error.message : 'The run did not finish.';
        }
      }
      if (stoppedHere) {
        // The version that was cut short is not kept: its copy goes to the trash and the version waits as stopped.
        version.status = 'stopped';
        if (version.copyId) await deps.discard(version.copyId).catch(() => undefined);
        version.copyId = undefined;
      }
      await deps.save(job);
      if (stoppedHere) break;
    }
    job.state = controller.signal.aborted ? 'stopped' : 'done';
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
