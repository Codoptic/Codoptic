import { z } from 'zod';
import { comparisonDiff, discardComparison, keepTry, loadComparison, stopComparison, switchTry } from '@/lib/code-space/runtime/compareRuns';
import { saidPlainly } from '@/lib/code-space/runtime/modelTarget';
import { redactSecretText } from '@/lib/security/secrets';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string }> };
const notFound = () => Response.json({ error: 'There is no such comparison.' }, { status: 404 });
const MAX_DIFF = 2_000_000;

/** One try's changes as text: ?try=0. */
export async function GET(req: Request, { params }: Params) {
  const comparison = await loadComparison((await params).id);
  if (!comparison) return notFound();
  const index = Number(new URL(req.url).searchParams.get('try'));
  if (!Number.isInteger(index) || !comparison.tries[index]) return Response.json({ error: 'There is no such result.' }, { status: 400 });
  try {
    const diff = comparisonDiff(comparison, index);
    return Response.json({ diff: redactSecretText(diff.slice(0, MAX_DIFF)), cut: diff.length > MAX_DIFF });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'The changes could not be read.') }, { status: 409 });
  }
}

const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('stop') }),
  z.object({ action: z.literal('keep'), try: z.number().int().min(0).max(9) }),
  /** Puts another try's result in place of the kept one. */
  z.object({ action: z.literal('switch'), try: z.number().int().min(0).max(9) }),
  z.object({ action: z.literal('discard') }),
]);

export async function POST(req: Request, { params }: Params) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value);
  if (!body.success) return Response.json({ error: 'Invalid request body' }, { status: 400 });
  const { id } = await params;
  if (!(await loadComparison(id))) return notFound();
  try {
    if (body.data.action === 'stop') return Response.json({ stopped: stopComparison(id) });
    if (body.data.action === 'keep') return Response.json({ kept: (await keepTry(id, body.data.try)).kept });
    if (body.data.action === 'switch') return Response.json({ kept: (await switchTry(id, body.data.try)).kept });
    await discardComparison(id);
    return Response.json({ discarded: true });
  } catch (error) {
    return Response.json({ error: saidPlainly(error, 'That could not be done.') }, { status: 409 });
  }
}
