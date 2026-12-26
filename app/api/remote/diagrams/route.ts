import { ShareSchema, shareDiagrams } from '@/lib/remote/diagrams';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

/** The diagrams saved in the Mac's browser, for the phone to look at. Not reachable from the phone. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.content);
  if (!read.ok) return read.response;
  const parsed = ShareSchema.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Those diagrams could not be read.' }, { status: 400 });
  return Response.json({ on: await shareDiagrams(parsed.data) });
}
