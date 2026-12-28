import { promises as fs } from 'node:fs';
import path from 'node:path';
import { artifactFileStem } from '@/lib/code-space/agent/artifacts';
import { projectStateDir, projectStatePath } from '@/lib/code-space/projectStateDir';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { contentTypeOf, dispositionOf } from '@/lib/remote/contentTypes';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { isLive } from '@/lib/remote/inbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A picture this run saved, such as the Simulator or a page. Only a file inside this project's state folder is sent. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const id = new URL(req.url).searchParams.get('id') ?? '';
  const run = await readRunRecord(runId, isLive);
  if (!run) return Response.json({ error: { code: 'gone', message: 'That run is no longer in the list.' } }, { status: 404 });
  const stem = artifactFileStem(id);
  if (!stem.startsWith('artifact-') || stem.length > 200) return Response.json({ error: { code: 'not_sent', message: 'That is not a picture of this run.' } }, { status: 400 });
  const safeRun = runId.replace(/[^a-zA-Z0-9_.-]+/g, '-');
  const note = path.join(projectStatePath(run.projectRoot, 'runs', safeRun, 'artifacts'), `${stem}.txt`);
  const named = (await fs.readFile(note, 'utf8').catch(() => '')).trim();
  if (!named || named.includes('\0')) return Response.json({ error: { code: 'gone', message: 'That picture is no longer there.' } }, { status: 404 });
  const root = await fs.realpath(projectStateDir(run.projectRoot)).catch(() => null);
  const full = await fs.realpath(named).catch(() => null);
  if (!root || !full) return Response.json({ error: { code: 'gone', message: 'That picture is no longer there.' } }, { status: 404 });
  const inside = path.relative(root, full);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return Response.json({ error: { code: 'not_sent', message: 'That picture is outside this run, so it is not sent.' } }, { status: 403 });
  const kind = contentTypeOf(full);
  if (kind.viewable !== 'image') return Response.json({ error: { code: 'not_sent', message: 'That is not a picture.' } }, { status: 415 });
  const bytes = await fs.readFile(full);
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': kind.type,
      'content-length': String(bytes.length),
      'content-disposition': dispositionOf(path.basename(full), true),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
