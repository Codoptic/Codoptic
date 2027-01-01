/** Try it and Compare on a Tic agent: read the last run, and save one of its rows as an example. Nothing here sends or runs a model. */
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { readLastTry } from '@/lib/tic/agents/lastTry';
import { correctExpected, saveLastTryExample } from '@/lib/tic/agents/saveExample';
import { addExample, deleteExample, editExample, examplesOf } from '@/lib/tic/agents/exampleEdits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TicId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const Body = z.discriminatedUnion('do', [
  z.object({ do: z.literal('saveExample'), tic: TicId, index: z.number().int().min(0).max(50) }).strict(),
  // C14: a not-met row's expected result is corrected in the example it came from.
  z.object({ do: z.literal('correct'), tic: TicId, input: z.string().min(1).max(500), expected: z.string().max(500) }).strict(),
  // The examples on the agent card: one input with the result it should give. Changes nothing else.
  z.object({ do: z.literal('addExample'), tic: TicId, input: z.string().max(500), expected: z.string().max(500) }).strict(),
  z.object({ do: z.literal('editExample'), tic: TicId, index: z.number().int().min(0).max(9), input: z.string().max(500), expected: z.string().max(500) }).strict(),
  z.object({ do: z.literal('deleteExample'), tic: TicId, index: z.number().int().min(0).max(9) }).strict(),
]);

export async function GET(req: Request) {
  const tic = TicId.safeParse(new URL(req.url).searchParams.get('tic'));
  if (!tic.success) return Response.json({ error: 'Say which Tic.' }, { status: 400 });
  return Response.json({ lastTry: await readLastTry(tic.data), examples: await examplesOf(tic.data) });
}

export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'That is not something examples can do.' }, { status: 400 });
  const body = parsed.data;
  if (body.do === 'correct') {
    const corrected = await correctExpected(body.tic, body.input, body.expected);
    return corrected.ok ? Response.json({ text: corrected.text }) : Response.json({ error: corrected.reason }, { status: 409 });
  }
  if (body.do === 'addExample') {
    const added = await addExample(body.tic, body.input, body.expected);
    return added.ok ? Response.json({ text: added.text }) : Response.json({ error: added.reason }, { status: 409 });
  }
  if (body.do === 'editExample') {
    const edited = await editExample(body.tic, body.index, body.input, body.expected);
    return edited.ok ? Response.json({ text: edited.text }) : Response.json({ error: edited.reason }, { status: 409 });
  }
  if (body.do === 'deleteExample') {
    const removed = await deleteExample(body.tic, body.index);
    return removed.ok ? Response.json({ text: removed.text }) : Response.json({ error: removed.reason }, { status: 409 });
  }
  const saved = await saveLastTryExample(body.tic, body.index);
  return saved.ok ? Response.json({ text: saved.text }) : Response.json({ error: saved.reason }, { status: 409 });
}
