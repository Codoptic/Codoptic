import { z } from 'zod';
import { answerToolCall } from '@/lib/code-space/runtime/answerToolCall';
import { getParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { home } from '@/lib/remote/inbox';
import { act, once } from '@/lib/remote/actions';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { answerApprovalFromPhone } from '@/lib/needsYou/phoneAnswer';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * One answer from Needs you on the phone: an approval (once, or a decline) or one question. Anything else in the body is
 * refused, so no standing permission can be asked for here: no "always", no rule, no wider mode, no site.
 */
const requestId = z.string().min(8).max(64);
const Approval = z.strictObject({
  requestId,
  id: z.string().startsWith('approval:').min(10).max(300),
  decision: z.enum(['approve', 'decline']),
  fingerprint: z.string().min(8).max(64),
});
const Question = z.strictObject({
  requestId,
  id: z.string().startsWith('question:').min(10).max(300),
  runId: z.string().min(1).max(200),
  questionId: z.string().min(1).max(200),
  picks: z.array(z.string().max(2_000)).max(100),
  text: z.string().trim().max(8_000).optional(),
});
const Body = z.union([Approval, Question]);
const STATUS: Record<string, number> = { risky: 403, changed: 409, answered: 409, gone: 409, not_possible: 400, empty: 400, failed: 502 };

export async function POST(req: Request) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, code: 'bad_request', said: 'That is not something Needs you can answer here. Open it to answer.' }, { status: 400 });
  const body = parsed.data;
  const key = `${caller.phoneId}:needs:${body.requestId}`;

  if ('decision' in body) {
    const result = await once(key, async () => {
      const outcome = await answerApprovalFromPhone(
        { toolCallId: body.id.slice('approval:'.length), decision: body.decision, fingerprint: body.fingerprint },
        {
          parked: (toolCallId) => getParkedToolCall(toolCallId) ?? null,
          needs: async () => (await home()).needs,
          settle: (toolCallId, answer) => answerToolCall(toolCallId, answer),
        },
      );
      return outcome.ok ? { ok: true as const, said: outcome.said } : { ok: false as const, code: outcome.code, said: outcome.said };
    });
    return Response.json(result, { status: result.ok ? 200 : (STATUS[result.code] ?? 409) });
  }

  // A question: the id must name the run it belongs to, then the conversation's own answer path checks it is still waiting.
  if (body.id !== `question:${body.runId}`) return Response.json({ ok: false, code: 'bad_request', said: 'That is not a question of Needs you.' }, { status: 400 });
  const text = body.text?.trim() || undefined;
  const result = await once(key, () => act({ do: 'answer', requestId: body.requestId, runId: body.runId, questionId: body.questionId, picks: body.picks, ...(text ? { text } : {}) }, null));
  return Response.json(result, { status: result.ok ? 200 : (STATUS[result.code] ?? 409) });
}
