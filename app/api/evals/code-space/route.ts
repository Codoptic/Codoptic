/** Code Space saved examples: save a finished run as an example, list an item's examples, and compare two versions of it. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { compareCodeSpaceItem } from '@/lib/code-space/eval/compareItem';
import { compareEstimate } from '@/lib/code-space/eval/estimate';
import { caseDir, deleteCase, listCases, saveCase, updateCase } from '@/lib/code-space/eval/caseStore';
import { draftFromRun } from '@/lib/code-space/eval/saveRun';
import { projectTrustMissing, providerKeyMissing, runtimeAttempt } from '@/lib/code-space/eval/runAttempt';
import { unsavedChanges } from '@/lib/code-space/eval/unsaved';
import { sweepLeftCopiesOnce } from '@/lib/code-space/eval/copyLedger';
import { modelJudge } from '@/lib/code-space/eval/judge';
import { readJob, writeJob } from '@/lib/code-space/eval/jobs';
import { AgentRuntimeRequestSchema } from '@/lib/code-space/runtime/run/schemas';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Id = z.string().regex(/^[A-Za-z0-9_-]{4,80}$/);
const Item = z.string().regex(/^(agent|skill):[a-z0-9][a-z0-9_-]{0,63}$/);
const Project = z.string().min(1).max(1_000);
const Version = z.object({ label: z.string().min(1).max(80), text: z.string().min(1).max(64 * 1024) }).strict();
const Model = z.object({
  providerId: AgentRuntimeRequestSchema.shape.providerId,
  model: z.string().max(200),
  apiKey: z.string().max(500).optional(),
  endpoint: z.string().max(500).optional(),
}).strict();

const CheckSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('contains'), text: z.string().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('pattern'), pattern: z.string().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('fileExists'), path: z.string().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('toolUsed'), tool: z.string().min(1).max(200) }).strict(),
]);

const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('add'), projectRoot: Project, item: Item, input: z.string().min(1).max(8_000), expected: z.string().max(8_000).default(''), checks: z.array(CheckSchema).max(20).default([]) }).strict(),
  z.object({ do: z.literal('edit'), projectRoot: Project, item: Item, id: z.string().max(64), input: z.string().max(8_000).optional(), expected: z.string().max(8_000).optional(), checks: z.array(CheckSchema).max(20).optional() }).strict(),
  z.object({ do: z.literal('delete'), projectRoot: Project, item: Item, id: z.string().max(64) }).strict(),
  z.object({ do: z.literal('text'), projectRoot: Project, item: Item }).strict(),
  // A run's id holds colons (run:<time>:<id>), so it is checked with them allowed.
  z.object({ do: z.literal('save'), projectRoot: Project, item: Item, runId: z.string().regex(/^[A-Za-z0-9_:-]{4,120}$/) }).strict(),
  z.object({ do: z.literal('list'), projectRoot: Project, item: Item }).strict(),
  z.object({
    do: z.literal('compare'),
    compareId: Id,
    projectRoot: Project,
    item: Item,
    /** 'empty': a skill with no project files runs in an empty folder. Its examples still come from the project. */
    copy: z.enum(['project', 'empty']).default('project'),
    baseline: Version,
    candidate: Version,
    runs: z.number().int().min(1).max(10).default(5),
    /** B8: include the person's tracked unsaved changes in each copy. */
    withUnsaved: z.boolean().default(false),
    model: Model,
  }).strict(),
  z.object({ do: z.literal('unsaved'), projectRoot: Project }).strict(),
  z.object({ do: z.literal('stop'), compareId: Id }).strict(),
  // E1 point 2: the price of one run, from the kept runs' tokens and the person's own price. No project is read.
  z.object({ do: z.literal('estimate'), item: Item, model: Model }).strict(),
]);

/** Comparisons in progress, by id, so a Stop can reach them. */
const live = globalThis as typeof globalThis & { __codopticEvalCompares?: Map<string, AbortController> };
const running = (live.__codopticEvalCompares ??= new Map<string, AbortController>());

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return bad('That is not something examples can do.');
  const body = parsed.data;

  if (body.do === 'stop') {
    const controller = running.get(body.compareId);
    if (!controller) return Response.json({ stopped: false });
    controller.abort();
    return Response.json({ stopped: true });
  }

  if (body.do === 'estimate') return Response.json(await compareEstimate(body.item, body.model.providerId, body.model.model));

  const guarded = guardPath(body.projectRoot);
  if (!guarded.ok) return bad(guarded.reason ?? 'Invalid project path');
  const root = guarded.resolved;
  if (body.do === 'unsaved') return Response.json(unsavedChanges(root));
  if (!caseDir(root, body.item)) return bad('That item has no valid name.');

  if (body.do === 'list') return Response.json(await listCases(root, body.item));
  // An example typed by the person. The same input cannot be saved twice; saveCase says so.
  if (body.do === 'add') {
    const saved = await saveCase(root, body.item, { input: body.input, expected: body.expected, checks: body.checks, expectedFromRun: false });
    return saved.ok ? Response.json({ id: saved.id }, { status: 201 }) : Response.json({ error: saved.reason }, { status: 409 });
  }
  // C13: an example's expected result, input or checks are corrected in place, or the example is deleted.
  if (body.do === 'edit') {
    const result = await updateCase(root, body.item, body.id, { input: body.input, expected: body.expected, checks: body.checks });
    return result.ok ? Response.json({ ok: true }) : Response.json({ error: result.reason }, { status: 409 });
  }
  if (body.do === 'delete') return Response.json({ deleted: await deleteCase(root, body.item, body.id) });
  // C17: the text a comparison starts from is the item's own file. The item name is already limited to safe characters.
  if (body.do === 'text') {
    const [kind, name] = body.item.split(':') as ['agent' | 'skill', string];
    const file = kind === 'agent' ? path.join(root, '.codoptic', 'agents', `${name}.md`) : path.join(root, '.codoptic', 'skills', name, 'SKILL.md');
    try {
      return Response.json({ text: await fs.readFile(file, 'utf8') });
    } catch {
      return bad('That agent or skill has no file in this project.', 404);
    }
  }

  if (body.do === 'save') {
    const draft = await draftFromRun(body.runId);
    if (!draft.ok) return Response.json({ error: draft.reason }, { status: 409 });
    const saved = await saveCase(root, body.item, draft.draft);
    return saved.ok ? Response.json({ id: saved.id }) : Response.json({ error: saved.reason }, { status: 409 });
  }

  const { cases } = await listCases(root, body.item);
  if (!cases.length) return Response.json({ error: 'Save at least one example first.' }, { status: 409 });
  if (running.has(body.compareId)) return bad('That comparison is already running.', 409);
  // Before any run: a model with no key cannot answer, so the comparison does not start and nothing is counted.
  const missingKey = await providerKeyMissing(body.model, root);
  if (missingKey) return bad(missingKey, 409);
  const untrusted = await projectTrustMissing(body.copy === 'project' ? root : null);
  // V1-E7 point 2: the refusal says so, so the panel can show the files and the one press that trusts them.
  if (untrusted) return Response.json({ error: untrusted, trustNeeded: true }, { status: 409 });
  const [kind, name] = body.item.split(':') as ['agent' | 'skill', string];
  if (kind === 'agent' && body.copy === 'empty') return bad('An agent runs in its project, so it cannot use an empty folder.');
  // B11: copies a crashed earlier process left are removed once, before this process makes any.
  await sweepLeftCopiesOnce();
  const controller = new AbortController();
  running.set(body.compareId, controller);
  const planned = cases.length * 2 * body.runs;
  const startedAt = Date.now();
  // C15: the comparison is a job. It goes on after this reply; the page reads its progress with GET, also after a reload.
  await writeJob({ compareId: body.compareId, item: body.item, state: 'running', runsFinished: 0, runsPlanned: planned, startedAt, updatedAt: startedAt });
  void (async () => {
    try {
      const outcome = await compareCodeSpaceItem({
        itemId: `code-space:${body.item}`,
        projectRoot: body.copy === 'project' ? root : null,
        cases,
        baseline: body.baseline,
        candidate: body.candidate,
        runs: body.runs,
        withUnsaved: body.withUnsaved,
        signal: controller.signal,
        attempt: runtimeAttempt(body.model, { kind, name }),
        judge: modelJudge(body.model),
        onProgress: (runsFinished, runsPlanned) => void writeJob({ compareId: body.compareId, item: body.item, state: 'running', runsFinished, runsPlanned, startedAt, updatedAt: Date.now() }).catch(() => undefined),
      });
      await writeJob({ compareId: body.compareId, item: body.item, state: outcome.stopped ? 'stopped' : 'done', runsFinished: outcome.runsFinished, runsPlanned: outcome.runsPlanned, startedAt, updatedAt: Date.now(), result: outcome });
    } catch (error) {
      await writeJob({ compareId: body.compareId, item: body.item, state: 'failed', runsFinished: 0, runsPlanned: planned, startedAt, updatedAt: Date.now(), error: error instanceof Error ? error.message.slice(0, 200) : 'The comparison failed.' }).catch(() => undefined);
    } finally {
      running.delete(body.compareId);
    }
  })();
  return Response.json({ compareId: body.compareId, state: 'running', runsPlanned: planned }, { status: 202 });
}

/** The job's progress, or its result once it is done. Reads the same after a reload, and after a restart. */
export async function GET(req: Request) {
  const compareId = new URL(req.url).searchParams.get('compareId') ?? '';
  const job = await readJob(compareId, new Set(running.keys()));
  return job ? Response.json(job) : bad('No such comparison.', 404);
}
