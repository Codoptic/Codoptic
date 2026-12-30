import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { getEventStore } from '@/lib/code-space/runtime/eventStore';
import { saveWorkflowFile } from '@/lib/code-space/runtime/workflows/workflowFiles';
import { previewFromRun, workflowTextFromPreview } from '@/lib/code-space/runtime/workflows/workflowSavePreview';
import { writeWorkflowKeepingTrust } from '@/lib/code-space/runtime/workflows/workflowTrust';

export const runtime = 'nodejs';

const Body = z.object({
  projectRoot: z.string().min(1).max(4_096),
  runId: z.string().min(1).max(200),
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(''),
  steps: z.array(z.object({ id: z.string().max(80), does: z.string().max(8_000), mode: z.enum(['read', 'write']), files: z.array(z.string().max(300)).max(50) })).max(50),
  /** File names the steps name, as inputs: the name a person gives it, and the file it stands for. */
  inputs: z.array(z.object({ name: z.string().max(40), example: z.string().max(300) })).max(8).default([]),
});

async function folderOf(projectRoot: string): Promise<string | null> {
  const guarded = guardPath(projectRoot);
  if (!guarded.ok) return null;
  const isFolder = await fs.stat(guarded.resolved).then((info) => info.isDirectory(), () => false);
  return isFolder ? guarded.resolved : null;
}

/** The save preview of an ordinary run: its finished helpers as steps. Read only. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const runId = url.searchParams.get('runId') ?? '';
  const root = await folderOf(url.searchParams.get('projectRoot') ?? '');
  if (!root || !runId) return Response.json({ ok: false, reason: 'That run or project folder was not found.' }, { status: 400 });
  const events = await getEventStore().list(runId, 0);
  const preview = previewFromRun(events, runId);
  if (!preview.steps.length) return Response.json({ ok: false, reason: 'This run has no finished helper steps to save.' }, { status: 404 });
  return Response.json({ ok: true, ...preview });
}

/** Saves the steps as the person arranged them. Refused, with the reasons, when they cannot run. Never overwrites a workflow by name. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, reason: 'The save request was not understood.' }, { status: 400 });
  const root = await folderOf(parsed.data.projectRoot);
  if (!root) return Response.json({ ok: false, reason: 'That project folder does not exist on this Mac.' }, { status: 400 });
  const built = workflowTextFromPreview({ name: parsed.data.name, description: parsed.data.description || `Saved from a run of a helper task.`, steps: parsed.data.steps, inputs: parsed.data.inputs });
  if (built.problems.length) return Response.json({ ok: false, reason: built.problems.join('; ') }, { status: 400 });
  const saved = await writeWorkflowKeepingTrust(root, () => saveWorkflowFile(root, parsed.data.name, built.text));
  if (!saved.ok) return Response.json({ ok: false, reason: saved.reason }, { status: 409 });
  return Response.json({ ok: true, name: parsed.data.name, message: `Saved /${parsed.data.name}. Type /${parsed.data.name} to run it.` });
}
