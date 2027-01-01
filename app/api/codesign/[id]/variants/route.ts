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
import { DESIGN_ID, applyChange, createVersion, designsRoot, duplicateDesign, readDesign, trashDesign } from '@/lib/codesign/store';
import { differs } from '@/lib/codesign/variants/differs';
import { parseCount } from '@/lib/codesign/variants/directions';
import { VERSION_MARKER, readJob, writeJob, type VersionsJob } from '@/lib/codesign/variants/job';
import { isRunning, newJob, runJob, stopJob, type RunDeps } from '@/lib/codesign/variants/run';
import { keepVersion, type KeepDeps } from '@/lib/codesign/variants/keep';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

const VersionsBody = SessionBody.extend({
  action: z.enum(['start', 'resume', 'stop', 'keep']),
  /** What to make, in the person's words. Needed to start. */
  message: z.string().min(1).max(4000).optional(),
  count: z.number().int().optional(),
  /** Only this board is made and kept; absent means the whole design. */
  boardId: z.string().max(64).optional(),
  names: z.array(z.string().max(60)).max(6).optional(),
  /** The version to keep, counted from 1. */
  n: z.number().int().min(1).max(6).optional(),
}).strict();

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
    discard: (copyId) => trashDesign(copyId),
    // A version is the same as the design when its look and its boards are as they were: a turn that changed nothing is not one.
    changed: async (designId, copyId, boardId) => {
      const [original, copy] = await Promise.all([readDesign(designId), readDesign(copyId)]);
      if (!original || !copy) return false;
      return differs(original, copy, boardId);
    },
    // Stop reaches the model call through the run's own signal, so a stopped version ends at once.
    turn: async (copyId, prompt, runSignal) => {
      const { turn } = await runTurnWithRepair(copyId, { ...session, message: prompt }, () => undefined, runSignal);
      return { ok: turn.reason === 'answered', steps: 0, text: turn.text };
    },
    save: (job: VersionsJob) => writeJob(job),
  };
}

function keepDeps(): KeepDeps {
  return {
    read: (id) => readDesign(id),
    applyChange: (id, req) => applyChange(id, req),
    createVersion: (id, name, by) => createVersion(id, name, by),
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
    discard: (copyId) => trashDesign(copyId),
  };
}

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  if (!DESIGN_ID.test(id)) return plain('There is no such design.', 404);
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

  if (body.action === 'keep') {
    const job = await readJob(id);
    if (!job || body.n === undefined) return plain('There is no finished version to keep.', 400);
    if (isRunning(id)) return plain('Stop the versions before keeping one.', 409);
    const outcome = await keepVersion(job, body.n, keepDeps(), randomBytes(8).toString('hex'));
    if (!outcome.ok) return plain(outcome.detail, outcome.why === 'changed' ? 409 : 400);
    await writeJob(outcome.job);
    return Response.json({ revision: outcome.revision, job: outcome.job });
  }

  if (isRunning(id)) return plain('A set of versions is already being made for this design.', 409);
  let job: VersionsJob;
  if (body.action === 'start') {
    const count = parseCount(body.count);
    if (!count.ok) return plain(count.message, 400);
    if (!body.message) return plain('Say what to make, then try again.', 400);
    if (body.boardId && !design.boards.some((b) => b.id === body.boardId)) return plain('There is no such board in this design.', 400);
    job = newJob({ designId: id, baseRevision: design.revision, request: body.message, count: count.count, boardId: body.boardId, names: body.names });
  } else {
    const saved = await readJob(id, isRunning(id));
    if (!saved) return plain('There are no versions to go on with.', 404);
    job = saved;
  }
  // The run goes on in the background; its state is saved as it goes, and the panel reads it.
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
    await writeJob(job).catch(() => undefined);
  });
  return Response.json({ job, running: true }, { status: 202 });
}
