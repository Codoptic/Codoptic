import { promises as fs } from 'node:fs';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { dispositionOf, runFile } from '@/lib/remote/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** One file a run made or changed. Pictures show in the page; anything else is a download. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const runId = decodeURIComponent((await params).runId);
  const relative = new URL(req.url).searchParams.get('path') ?? '';
  const file = await runFile(runId, relative);
  if (!file.ok) return Response.json({ error: { code: 'not_sent', message: file.said } }, { status: file.status });
  const bytes = await fs.readFile(file.path);
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': file.type,
      'content-length': String(bytes.length),
      'content-disposition': dispositionOf(file.name, file.inline),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      // Even a file that is opened in the page cannot run script: it has no origin of its own and no scripts.
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
