/**
 * Starting or going on with a set of versions, one at a time per design. Two windows, or two servers on one Mac, that ask at
 * the same moment make one job: the job file is locked (the file lock in code-space runtime), the job is read under the lock,
 * and a job another live process is making is refused rather than started again.
 */
import { withFileLock } from '../../code-space/runtime/fileLock';
import { isRunning, newJob, type StartInput } from './run';
import { jobFile, ownedElsewhere, readJob, type VersionsJob } from './job';

export const BUSY_WORDS = 'A set of versions is already being made for this design.';

export type StartOutcome = { ok: true; job: VersionsJob } | { ok: false; status: 404 | 409; message: string };

/**
 * Makes a new job (`start`) or takes the saved one on (`resume`), and hands it to `run`, which starts it in the background.
 * `run` must start the job before it returns, so the next request sees it running.
 */
export async function startVersions(designId: string, mode: { kind: 'start'; input: StartInput } | { kind: 'resume' }, run: (job: VersionsJob) => void): Promise<StartOutcome> {
  return withFileLock(jobFile(designId), async (): Promise<StartOutcome> => {
    const saved = await readJob(designId, isRunning(designId));
    if (isRunning(designId) || (saved && ownedElsewhere(saved))) return { ok: false, status: 409, message: BUSY_WORDS };
    let job: VersionsJob;
    if (mode.kind === 'start') job = newJob(mode.input);
    else if (saved) job = saved;
    else return { ok: false, status: 404, message: 'There are no versions to go on with.' };
    run(job);
    return { ok: true, job };
  });
}
