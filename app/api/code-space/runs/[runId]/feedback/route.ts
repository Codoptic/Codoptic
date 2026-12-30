import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getEventStore } from '@/lib/code-space/runtime';
import { foldReplyMark } from '@/lib/code-space/replyMarks';
import { REPLY_REASON_MAX } from '@/lib/code-space/core';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';

const RateSchema = z.strictObject({
  rating: z.enum(['good', 'bad', 'clear']),
  reason: z.string().trim().max(REPLY_REASON_MAX).optional(),
});

/** The mark a run's last reply holds. The Mac and the phone both read it from here. */
export async function GET(_req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const { runId } = await paramsPromise;
  return NextResponse.json({ feedback: foldReplyMark(await getEventStore().list(runId)) });
}

/** Keeps a Good, Bad or cleared mark as a run event, the same event the phone writes. A reason comes only with a bad mark. */
export async function POST(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const { runId } = await paramsPromise;
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = RateSchema.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: 'Choose good, bad or clear.' }, { status: 400 });
  const store = getEventStore();
  if (!(await store.list(runId)).length) return NextResponse.json({ error: 'That run is no longer here.' }, { status: 404 });
  const rating = parsed.data.rating === 'clear' ? null : parsed.data.rating;
  const reason = rating === 'bad' ? parsed.data.reason || undefined : undefined;
  const stored = await store.emit({ type: 'reply.feedback', runId, payload: { ...(rating ? { rating } : {}), ...(reason ? { reason } : {}) } });
  return NextResponse.json({ feedback: rating ? { rating, ...(reason ? { reason } : {}), at: stored?.createdAt ?? Date.now() } : null });
}
