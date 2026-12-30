/**
 * Picture jobs started from a chat: try again, approval, and saving the picture where its owner keeps it. A request answers at
 * once; the picture is made in the background and saved when it is done. Nothing paid starts without a yes.
 * Kept outside lib/media so the shared job core does not know about Code Space or Tic.
 */
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveWorkspacePath } from '@/lib/code-space/runtime/repoMap';
import { chooseRoute, type Availability } from '@/lib/media/catalog';
import { pictureNameFor } from '@/lib/media/pictureName';
import { recordRunPictures } from '@/lib/media/runPictures';
import { approveJob, prepareRetry, requireJob, runJob, type RunnerDeps } from '@/lib/media/runner';
import { planImage } from '@/lib/media/service';
import { EXTENSION, MIME, outputFormatOf } from '@/lib/media/sniff';
import type { TicFile, Via } from '@/lib/tic/types';
import type { JobRecord, JobStore } from '@/lib/media/store';
import { ticFilesFolder } from '@/lib/tic/tools/work';
import { patchEntry, readThread } from '@/lib/tic/store';
import { deliverFiles } from '@/lib/tic/deliverFiles';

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
  // A private chat is never sent out: its try again takes a local model, whatever the first picture used.
  const privateChat = previous.destination?.kind === 'tic' && previous.destination.private === true;
  const local = { key: () => '', localEndpoint: deps.availability.localEndpoint };
  const planned = await planImage(
    { prompt: previous.prompt, op: previous.op, count: previous.count, size: previous.size, format: previous.format, model: privateChat ? undefined : previous.model, references, mask },
    previous.owner,
    privateChat ? { ...deps, availability: local } : deps,
  );
  if (!planned.ok) throw new Error(planned.error);
  const destination = previous.destination ? { ...previous.destination, ...(previous.destination.kind === 'tic' ? { from: previous.id } : {}) } : undefined;
  const job: JobRecord = { ...planned.planned.job, destination };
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
  if (job.status !== 'done' || !job.destination || job.delivered) return job;
  try {
    if (job.destination.kind === 'code') await saveInProject(job, job.destination);
    else await saveInTic(job, job.destination);
    const saved: JobRecord = { ...job, delivered: true };
    await store.save(saved);
    return saved;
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

/**
 * Saves a Tic picture in Tic's folder and adds it to the message it was made again from, as the next version. The channel the
 * request came from gets the picture too, unless the chat is private.
 */
async function saveInTic(job: JobRecord, dest: Extract<NonNullable<JobRecord['destination']>, { kind: 'tic' }>): Promise<void> {
  const folder = ticFilesFolder();
  await mkdir(path.join(folder, 'images'), { recursive: true, mode: 0o700 });
  for (const [index, output] of job.outputs.entries()) {
    const bytes = new Uint8Array(await readFile(output.file));
    const type = outputFormatOf(bytes);
    if (!type) throw new Error('the picture bytes do not match a PNG, JPEG or WebP');
    // Named from what was asked; a name already in the folder gets a number, so no picture is overwritten.
    const name = pictureNameFor(job.prompt, EXTENSION[type], (candidate) => existsSync(path.join(folder, 'images', candidate)));
    const rel = `images/${name}`;
    await writeFile(path.join(folder, rel), bytes, { mode: 0o600 });
    const file = { path: rel, mime: MIME[type], name, size: bytes.length, job: job.id, ...(dest.from ? { from: dest.from } : {}) };
    if (dest.from) await addVersion(dest.ticId, dest.from, file);
    if (dest.via && !dest.private) await deliverFiles(dest.ticId, dest.via as Via, [file], folder).catch(() => undefined);
  }
}

/** Puts the new version on the message that holds the picture it was made from. */
async function addVersion(ticId: string, fromJob: string, file: TicFile): Promise<void> {
  const holder = (await readThread(ticId)).find((entry) => entry.files?.some((item) => item.job === fromJob));
  if (!holder) throw new Error('the message that held the first picture is gone');
  await patchEntry(ticId, holder.id, (entry) => {
    entry.files = [...(entry.files ?? []), file];
  });
}

export { chooseRoute };
