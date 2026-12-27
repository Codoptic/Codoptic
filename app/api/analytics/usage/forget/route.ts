import { forgetBefore } from '@/lib/analytics/api';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Deletes the usage before a day. Permanent: the page asks the person first. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  return forgetBefore(read.value);
}
