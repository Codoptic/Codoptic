import { environmentNow } from '@/lib/costudio/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What this Mac can do for films: ffmpeg (and the one command when it is missing), a picture maker, and Finder. */
export async function GET() {
  return Response.json(await environmentNow());
}
