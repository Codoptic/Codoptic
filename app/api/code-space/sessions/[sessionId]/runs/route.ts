import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AgentModeSchema, AutonomyLevelSchema } from '@/lib/code-space/domain';
import { RunManager } from '@/lib/code-space/runtime';
import { clampAutonomy } from '@/lib/code-space/runtime/autonomyCeiling';

export const runtime = 'nodejs';

const Body = z.object({
  prompt: z.string().min(1),
  mode: AgentModeSchema.optional(),
  autonomy: AutonomyLevelSchema.optional(),
  model: z.string().optional(),
  openTabs: z.array(z.string()).optional(),
});

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ sessionId: string }> }) {
  const params = await paramsPromise;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body', details: parsed.error.issues }, { status: 400 });

  try {
    const autonomy = parsed.data.autonomy ? clampAutonomy(parsed.data.autonomy).value : undefined;
    const run = await new RunManager().createRun({ sessionId: params.sessionId, ...parsed.data, autonomy }, { openTabs: parsed.data.openTabs });
    return NextResponse.json({ run }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: toPublicError(error, 'The runs could not be listed.').message }, { status: 400 });
  }
}

