/**
 * Versions of a design: start, go on, stop, keep one, and read the state. A run is a background job: the start answers at once
 * and the panel reads the job's state. The person's model settings are used for the runs and never saved in the job.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { SessionBody } from '@/lib/research/session';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { runTurnWithRepair } from '@/lib/codesign/agent/repair';
import { DESIGN_ID, applyChange, designsRoot, duplicateDesign, readDesign, withDesignLock } from '@/lib/codesign/store';
import { differs } from '@/lib/codesign/variants/differs';
import { VERSION_MARKER, jobFile, readJob, writeJob, type VersionsJob } from '@/lib/codesign/variants/job';

/** The disk room a set of versions needs before its first copy: copies are small, this keeps a full disk from being filled. */
const NEEDS_BYTES = 500 * 1024 * 1024;
import { isRunning, runJob, stopJob, type RunDeps, type StartInput } from '@/lib/codesign/variants/run';
import { keepBothVersion, keepVersion, type KeepDeps } from '@/lib/codesign/variants/keep';
import { freeBytesAt, lowSpaceWordsFor } from '@/lib/costudio/freeSpace';
import { chatWithRetry } from '@/lib/agent/providers';
import { sessionFromBody } from '@/lib/research/session';
import { conflictWords, parseCount as parseVersionCount, planDirections } from '@/lib/codesign/variants/directions';
import { isPaidProvider } from '@/lib/codesign/variants/cost';
import { startVersions } from '@/lib/codesign/variants/start';
import { deleteVersionCopy, sweepOldVersions } from '@/lib/codesign/variants/retention';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const VersionsBody = SessionBody.extend({
  action: z.enum(['start', 'resume', 'stop', 'keep', 'keep-both', 'discard', 'directions']),
  /** The person said yes to the estimate of a paid model. Required to start when the model costs money. */
  paidYes: z.boolean().optional(),
  /** What to make, in the person's words. Needed to start. */
  message: z.string().min(1).max(4000).optional(),
  count: z.number().int().optional(),
  /** Only this board is made and kept; absent means the whole design. */
  boardId: z.string().max(64).optional(),
  names: z.array(z.string().max(60)).max(6).optional(),
  /** The version to keep, counted from 1. */
  n: z.number().int().min(1).max(6).optional(),
}).strict();

/** Changes a copy's title, under the copy's own lock. A design that is gone is left alone. */
async function retitle(copyId: string, title: string): Promise<boolean> {
  return withDesignLock(copyId, async () => {
    const file = path.join(designsRoot(), copyId, 'design.json');
    const design = JSON.parse(await fs.readFile(file, 'utf8')) as { title: string };
    design.title = title;
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(design));
    await fs.rename(temp, file);
    return true;
  }).catch(() => false);
}

const plain = (error: string, status: number) => Response.json({ error }, { status });

/** The real turn: the design model works on the copy with the person's settings, and a version is done when the turn finished. */
function liveDeps(session: z.infer<typeof SessionBody>): RunDeps {
  return {
    duplicate: async (id) => {
      const copy = await duplicateDesign(id);
      // A marker says this design is a version, so the start page can leave it out (listDesigns reads it, see the report).
      await fs.writeFile(path.join(designsRoot(), copy.id, VERSION_MARKER), JSON.stringify({ of: id, at: Date.now() }));
      return copy;
    },
    discard: (copyId) => deleteVersionCopy(copyId),
    // A version is the same as the design when its look and its boards are as they were: a turn that changed nothing is not one.
    changed: async (designId, copyId, boardId) => {
      const [original, copy] = await Promise.all([readDesign(designId), readDesign(copyId)]);
      if (!original || !copy) return false;
      return differs(original, copy, boardId);
    },
    // Stop reaches the model call through the run's own signal, so a stopped version ends at once.
    turn: async (copyId, prompt, runSignal) => {
      const { turn } = await runTurnWithRepair(copyId, { ...session, message: prompt }, () => undefined, runSignal);
      // An error from the model is an outage: the run waits and tries again, and pauses without failing the version.
      return { ok: turn.reason === 'answered', steps: 0, text: turn.text, outage: turn.reason === 'error' };
    },
    checkSpace: async () => lowSpaceWordsFor(await freeBytesAt(designsRoot()), NEEDS_BYTES),
    save: (job: VersionsJob) => writeJob(job),
  };
}

function keepDeps(): KeepDeps {
  return {
    read: (id) => readDesign(id),
    applyChange: (id, req) => applyChange(id, req),
    copyAssets: async (fromId, toId, assetIds) => {
      const from = await readDesign(fromId);
      if (!from) return;
      for (const id of assetIds) {
        const asset = from.assets[id];
        if (!asset || !/^[A-Za-z0-9._-]+$/.test(asset.file)) continue;
        await fs.mkdir(path.join(designsRoot(), toId, 'assets'), { recursive: true });
        await fs.copyFile(path.join(designsRoot(), fromId, 'assets', asset.file), path.join(designsRoot(), toId, 'assets', asset.file)).catch(() => undefined);
      }
    },
    discard: (copyId) => deleteVersionCopy(copyId),
  };
}

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return plain('There is no such design.', 404);
  await sweepOldVersions().catch(() => 0);
  return Response.json({ job: await readJob(id, isRunning(id)), running: isRunning(id) });
}

export async function POST(req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return plain('There is no such design.', 404);
  const read = await readJsonBody(req, BODY_LIMITS.agentRun);
  if (!read.ok) return read.response;
  const parsed = VersionsBody.safeParse(read.value);
  if (!parsed.success) return plain('Say what to make, then choose how many versions.', 400);
  const body = parsed.data;
  const design = await readDesign(id);
  if (!design) return plain('There is no such design.', 404);

  if (body.action === 'stop') return Response.json({ stopped: stopJob(id) });

  if (body.action === 'discard') {
    // A way out: the versions and their copies are deleted, and nothing is left in the trash or on the start page.
    if (isRunning(id)) return plain('Stop the versions before discarding them.', 409);
    const job = await readJob(id);
    if (!job) return Response.json({ discarded: 0 });
    let discarded = 0;
    for (const v of job.versions) if (v.copyId && (await deleteVersionCopy(v.copyId))) discarded += 1;
    await fs.rm(jobFile(id), { force: true });
    return Response.json({ discarded });
  }

  if (body.action === 'keep-both') {
    const job = await readJob(id);
    if (!job || body.n === undefined) return plain('There is no finished version to keep.', 400);
    if (isRunning(id)) return plain('Stop the versions before keeping one.', 409);
    const outcome = await keepBothVersion(job, body.n, {
      read: (d) => readDesign(d),
      discard: (copyId) => deleteVersionCopy(copyId),
      retitle: (copyId, title) => retitle(copyId, title),
      unmark: async (copyId) => {
        await fs.rm(path.join(designsRoot(), copyId, VERSION_MARKER), { force: true });
      },
    });
    if (!outcome.ok) return plain(outcome.detail, outcome.why === 'changed' ? 409 : 400);
    await fs.rm(jobFile(id), { force: true });
    return Response.json({ designId: outcome.job.designId, copyId: job.versions[body.n - 1]?.copyId ?? null });
  }

  if (body.action === 'keep') {
    const job = await readJob(id);
    if (!job || body.n === undefined) return plain('There is no finished version to keep.', 400);
    if (isRunning(id)) return plain('Stop the versions before keeping one.', 409);
    const outcome = await keepVersion(job, body.n, keepDeps(), randomBytes(8).toString('hex'));
    if (!outcome.ok) return plain(outcome.detail, outcome.why === 'changed' ? 409 : 400);
    await writeJob(outcome.job);
    return Response.json({ revision: outcome.revision, job: outcome.job });
  }

  if (body.action === 'directions') {
    // Names for the directions, shown before a start. A model that fails or is slow gives the fixed list.
    const count = parseVersionCount(body.count);
    if (!count.ok) return plain(count.message, 400);
    if (!body.message) return plain('Say what to make, then try again.', 400);
    const made = await sessionFromBody(body, 'codesign');
    const ask = made.ok
      ? (prompt: string, signal: AbortSignal) => chatWithRetry(made.session, [{ role: 'user', content: prompt }], { signal, usage: false })
      : null;
    return Response.json(await planDirections(body.message, count.count, ask));
  }

  if (body.action === 'start') {
    const count = parseVersionCount(body.count);
    if (!count.ok) return plain(count.message, 400);
    if (!body.message) return plain('Say what to make, then try again.', 400);
    if (body.boardId && !design.boards.some((b) => b.id === body.boardId)) return plain('There is no such board in this design.', 400);
    for (const name of body.names ?? []) {
      const words = conflictWords(name, body.message);
      if (words) return plain(words, 400);
    }
    // A paid model is asked first, with the estimate; nothing starts until the person says yes.
    if (isPaidProvider(body.providerId) && !body.paidYes) {
      return Response.json({ error: `This makes ${count.count} versions with a paid model. Each is a full run of the design model. Make them?`, needsYes: true, count: count.count }, { status: 409 });
    }
    const input: StartInput = { designId: id, baseRevision: design.revision, request: body.message, count: count.count, boardId: body.boardId, names: body.names };
    const outcome = await startVersions(id, { kind: 'start', input }, (job) => startRun(job, body));
    if (!outcome.ok) return plain(outcome.message, outcome.status);
    return Response.json({ job: outcome.job, running: true }, { status: 202 });
  }

  const outcome = await startVersions(id, { kind: 'resume' }, (job) => startRun(job, body));
  if (!outcome.ok) return plain(outcome.message, outcome.status);
  return Response.json({ job: outcome.job, running: true }, { status: 202 });
}

/** Starts a job in the background. Called under the job's file lock, so the job is running before the next request reads it. */
function startRun(job: VersionsJob, body: z.infer<typeof SessionBody>): void {
  void runJob(job, liveDeps(body)).catch(async (error: unknown) => {
    // A run that broke off in the middle is saved as failed, with the reason in words, so the panel can say so.
    const reason = error instanceof Error ? error.message : 'The run did not finish.';
    for (const v of job.versions) {
      if (v.status === 'running') {
        v.status = 'failed';
        v.error = reason;
      }
    }
    job.state = 'stopped';
    job.pid = undefined;
    await writeJob(job).catch(() => undefined);
  });
}
