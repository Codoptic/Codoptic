import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { transcript } from '@/lib/remote/transcript';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The conversation as Markdown, to keep or send on. */
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  if (!phoneCaller(req)) return notThePhone();
  const file = await transcript(decodeURIComponent((await params).runId).slice(0, 200));
  return file ? Response.json(file) : Response.json({ error: { message: 'That session is no longer in the list.' } }, { status: 404 });
}
