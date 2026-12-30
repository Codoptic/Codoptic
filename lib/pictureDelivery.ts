/**
 * Picture jobs started from a chat: try again, approval, and saving the picture where its owner keeps it. A request answers at
 * once; the picture is made in the background and saved when it is done. Nothing paid starts without a yes.
 * Kept outside lib/media so the shared job core does not know about Code Space or Tic.
 */
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveWorkspacePath } from '@/lib/code-space/runtime/repoMap';
import { chooseRoute, type Availability } from '@/lib/media/catalog';
import { recordRunPictures } from '@/lib/media/runPictures';
import { approveJob, prepareRetry, requireJob, runJob, type RunnerDeps } from '@/lib/media/runner';
import { planImage } from '@/lib/media/service';
import { EXTENSION, outputFormatOf } from '@/lib/media/sniff';
import type { JobRecord, JobStore } from '@/lib/media/store';
import { ticFilesFolder } from '@/lib/tic/tools/work';

export type PictureDeps = RunnerDeps & { availability: Availability; monthlyPaidCapUsd?: number };

/** Runs a queued job in the background, then saves its picture. Errors are kept on the job, never thrown into a request. */
export function startInBackground(deps: PictureDeps, id: string): void {
  void runJob(deps, id)
    .then((job) => deliver(deps.store, job))
    .catch(() => undefined);
}

/** Makes the same picture again from the words and references of an earlier job, in the same place as the first one. */
export async function tryAgain(deps: PictureDeps, previous: JobRecord): Promise<{ job: JobRecord; needsApproval: boolean }> {
  const dir = deps.store.dir(previous.id);
  const references: Uint8Array[] = [];
  for (const name of previous.inputs) references.push(new Uint8Array(await readFile(path.join(dir, name))));
  const mask = previous.mask ? new Uint8Array(await readFile(path.join(dir, previous.mask))) : undefined;
  const planned = await planImage(
    { prompt: previous.prompt, op: previous.op, count: previous.count, size: previous.size, format: previous.format, model: previous.model, references, mask },
    previous.owner,
    deps,
  );
  if (!planned.ok) throw new Error(planned.error);
  const job: JobRecord = { ...planned.planned.job, destination: previous.destination };
  await deps.store.save(job);
  if (planned.planned.route.needsApproval) return { job, needsApproval: true };
  startInBackground(deps, job.id);
  return { job, needsApproval: false };
}

/** The person said yes to a paid job: its cost is the estimate shown, and it is sent only now. */
export async function approveAndStart(deps: PictureDeps, id: string): Promise<JobRecord> {
  const current = await requireJob(deps, id);
  const approved = await approveJob(deps, id, current.estimate.totalUsd ?? null);
  startInBackground(deps, id);
  return approved;
}

/** Puts a cut-off free or local job back in the queue, and runs it in the background. */
export async function retryInBackground(deps: PictureDeps, id: string): Promise<JobRecord> {
  const queued = await prepareRetry(deps, id);
  startInBackground(deps, id);
  return queued;
}

/**
 * Saves a finished picture where its owner keeps it. A project picture gets a fresh name beside the first one, and is recorded
 * for its run; a Tic picture goes to Tic's folder under the job's own name. A failure is kept on the job.
 */
export async function deliver(store: JobStore, job: JobRecord): Promise<JobRecord> {
  if (job.status !== 'done' || !job.destination) return job;
  try {
    if (job.destination.kind === 'code') await saveInProject(job, job.destination);
    else await saveInTic(job);
    return job;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'the picture could not be saved';
    const next: JobRecord = { ...job, error: `The picture was made, but it was not saved: ${message}` };
    await store.save(next);
    return next;
  }
}

async function saveInProject(job: JobRecord, dest: Extract<NonNullable<JobRecord['destination']>, { kind: 'code' }>): Promise<void> {
  const base = dest.rel.replace(/\.[^./]+$/, '');
  for (const [index, output] of job.outputs.entries()) {
    const bytes = new Uint8Array(await readFile(output.file));
    const real = outputFormatOf(bytes);
    if (!real) throw new Error('the picture bytes do not match a PNG, JPEG or WebP');
    const suffix = job.outputs.length > 1 ? `-${index + 1}` : '';
    let saved = '';
    for (let k = 2; k < 1000 && !saved; k += 1) {
      const candidate = `${base}-${k}${suffix}.${EXTENSION[real]}`;
      const abs = await resolveWorkspacePath(dest.rootPath, candidate, { allowMissing: true });
      if (!abs) throw new Error(`the path is outside the project: ${candidate}`);
      const existing = await lstat(abs).catch(() => null);
      if (existing?.isSymbolicLink()) throw new Error(`the path is a link: ${candidate}`);
      if (existing) continue;
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, bytes);
      saved = candidate;
    }
    if (!saved) throw new Error('no free name was found beside the first picture');
    recordRunPictures(dest.runId, dest.rootPath, [saved]);
  }
}

async function saveInTic(job: JobRecord): Promise<void> {
  const folder = ticFilesFolder();
  await mkdir(path.join(folder, 'images'), { recursive: true, mode: 0o700 });
  for (const [index, output] of job.outputs.entries()) {
    const bytes = new Uint8Array(await readFile(output.file));
    const type = outputFormatOf(bytes);
    if (!type) throw new Error('the picture bytes do not match a PNG, JPEG or WebP');
    await writeFile(path.join(folder, 'images', `${job.id}-${index + 1}.${EXTENSION[type]}`), bytes, { mode: 0o600 });
  }
}

export { chooseRoute };
