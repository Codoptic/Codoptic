import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { acceptExtraDir, MAX_EXTRA_DIRS, mergeExtraDirs } from '@/lib/code-space/runtime/extraDirs';
import { loadExtraDirs, saveExtraDirs } from '@/lib/code-space/runtime/sessionExtraDirs';
import { ProjectManager } from '@/lib/code-space/runtime/projectManager';
import { loadUserHooks, runDirectoryAddedHooks } from '@/lib/code-space/runtime/userHooks';

export const runtime = 'nodejs';

const Body = z.object({
  root: z.string().trim().min(1).max(1_000).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  path: z.string().trim().min(1).max(1_000),
});

/** Adds a folder this conversation may read and edit, the same as `/add-dir`. */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Name the folder to add.' }, { status: 400 });
  const root = parsed.data.root
    || (parsed.data.projectId ? (await new ProjectManager().getProject(parsed.data.projectId))?.rootPath : undefined);
  if (!root) return NextResponse.json({ error: 'Open a project first.' }, { status: 400 });
  const accepted = await acceptExtraDir(root, parsed.data.path);
  if (!accepted.ok) return NextResponse.json({ error: accepted.reason }, { status: 400 });
  const current = await loadExtraDirs(sessionId, root);
  if (current.length >= MAX_EXTRA_DIRS && !current.includes(accepted.path)) {
    return NextResponse.json({ error: `This conversation already has ${MAX_EXTRA_DIRS} added folders.` }, { status: 400 });
  }
  const extraDirs = mergeExtraDirs(current, [accepted.path]);
  await saveExtraDirs(sessionId, root, extraDirs);
  void loadUserHooks(root).then((hooks) => runDirectoryAddedHooks(hooks, { root, runId: sessionId, path: accepted.path })).catch(() => undefined);
  return NextResponse.json({ ok: true, extraDirs, said: `Added ${accepted.path}. Name its files by their full path.` });
}
