import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCodeSpaceStore, getEventStore } from '@/lib/code-space/runtime';

export const runtime = 'nodejs';

const Body = z.object({ reason: z.string().optional() });

export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ patchId: string }> }) {
  const params = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value ?? {});
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  const store = getCodeSpaceStore();
  const data = await store.read();
  const patch = data.patches.find((item) => item.id === params.patchId);
  if (!patch) return NextResponse.json({ error: 'Patch not found' }, { status: 404 });
  const updated = { ...patch, status: 'rejected' as const, rejectedAt: Date.now() };
  await store.upsert('patches', updated);
  await getEventStore().emit({ type: 'patch.rejected', projectId: updated.projectId, runId: updated.runId, payload: { patchId: updated.id, reason: parsed.data.reason } });
  return NextResponse.json({ patch: updated });
}

