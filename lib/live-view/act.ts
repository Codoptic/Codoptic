import { NextResponse } from 'next/server';
import { z } from 'zod';
import { personInput, pickSource, reveal, setMode, skipNeed } from './hub';

const at = { x: z.number().finite(), y: z.number().finite() };
/** What the person can do on the live view. */
export const ScreenAct = z.discriminatedUnion('do', [
  z.object({ do: z.literal('mode'), mode: z.enum(['agent', 'person', 'together']) }),
  z.object({ do: z.literal('pick'), source: z.string().max(200) }),
  z.object({ do: z.literal('reveal') }),
  z.object({ do: z.literal('skip') }),
  z.object({
    do: z.literal('input'),
    inputs: z.array(z.union([
      z.object({ kind: z.enum(['move', 'drag']), ...at }),
      z.object({ kind: z.enum(['down', 'up']), ...at, button: z.enum(['left', 'right']).optional(), count: z.number().int().min(1).max(3).optional(), held: z.number().int().min(0).max(15).optional() }),
      z.object({ kind: z.literal('wheel'), ...at, dx: z.number().finite(), dy: z.number().finite() }),
      z.object({ kind: z.literal('text'), text: z.string().max(20_000) }),
      z.object({ kind: z.literal('key'), key: z.string().max(40) }),
      z.object({ kind: z.literal('answer'), ok: z.boolean(), text: z.string().max(2_000).optional() }),
    ])).min(1).max(60),
  }),
]);

export async function carryOut(runId: string, act: z.infer<typeof ScreenAct>): Promise<Response> {
  try {
    if (act.do === 'mode') setMode(runId, act.mode);
    else if (act.do === 'pick' && !pickSource(runId, act.source)) return NextResponse.json({ error: 'That is closed.' }, { status: 409 });
    else if (act.do === 'reveal') await reveal(runId);
    else if (act.do === 'skip' && !skipNeed(runId)) return NextResponse.json({ error: 'That is no longer needed.' }, { status: 409 });
    else if (act.do === 'input') for (const input of act.inputs) {
      const problem = await personInput(runId, input);
      if (problem) return NextResponse.json({ error: problem }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message.slice(0, 300) : 'That did not work.' }, { status: 502 });
  }
}
