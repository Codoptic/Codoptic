import { budgetsView, saveBudgets } from '@/lib/analytics/api';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(budgetsView());
}

/** Saves the token limits (off by default) and, when sent, a price. */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  return saveBudgets(read.value);
}
