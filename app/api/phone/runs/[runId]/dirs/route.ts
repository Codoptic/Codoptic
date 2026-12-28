import { z } from 'zod';
import { acceptExtraDir, MAX_EXTRA_DIRS, mergeExtraDirs } from '@/lib/code-space/runtime/extraDirs';
import { loadExtraDirs, saveExtraDirs } from '@/lib/code-space/runtime/sessionExtraDirs';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';
import { loadUserHooks, runDirectoryAddedHooks } from '@/lib/code-space/runtime/userHooks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.object({ path: z.string().trim().min(1).max(1_000) });

/** Adds a folder this conversation may read and edit. The phone names the run, never the project folder. */
export async function POST(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const run = await readRunRecord(decodeURIComponent((await params).runId), isLive);
  if (!run) return Response.json({ error: 'That session is no longer in the list.' }, { status: 404 });
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return Response.json({ error: 'Name the folder to add.' }, { status: 400 });
  const accepted = await acceptExtraDir(run.projectRoot, parsed.data.path);
  if (!accepted.ok) return Response.json({ error: accepted.reason }, { status: 400 });
  const current = await loadExtraDirs(run.sessionId, run.projectRoot);
  if (current.length >= MAX_EXTRA_DIRS && !current.includes(accepted.path)) {
    return Response.json({ error: `This conversation already has ${MAX_EXTRA_DIRS} added folders.` }, { status: 400 });
  }
  const extraDirs = mergeExtraDirs(current, [accepted.path]);
  await saveExtraDirs(run.sessionId, run.projectRoot, extraDirs);
  void loadUserHooks(run.projectRoot).then((hooks) => runDirectoryAddedHooks(hooks, { root: run.projectRoot, runId: run.runId, path: accepted.path })).catch(() => undefined);
  return Response.json({ ok: true, extraDirs, said: `Added ${accepted.path}. Name its files by their full path.` });
}
