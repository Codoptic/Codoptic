import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { longTimeout } from '@/lib/code-space/runtime/longTimer';
import { maxRunMs } from '@/lib/code-space/runtime/runTimeLimit';
import { attachClient, CLIENT_KIND_HEADER, isHeadlessClient, listActiveRuns, trackRun, untrackRun } from '@/lib/code-space/runtime/runClients';
import { NextRequest } from 'next/server';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime, ResumeValidationRequestSchema } from '@/lib/code-space/runtime/agentRuntime';
import { encodeSseEvent } from '@/lib/code-space/runtime/events';
import { guardPath } from '@/lib/security/pathGuard';
import { createSafeSseWriter } from '@/lib/code-space/runtime/safeSseWriter';
import { requestProblem } from '@/lib/security/requestProblem';

export const runtime = 'nodejs';

/**
 * Resume a code run after the pre-validation diff gate. The original agent run pauses with a
 * `diff_confirmation_required` event; this endpoint runs validation/repair (decision: confirm)
 * or reverts the applied changes (decision: cancel), streaming the same SSE event protocol.
 */
export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = ResumeValidationRequestSchema.safeParse(read.value);
  if (!body.success) return Response.json({ error: requestProblem(body.error) }, { status: 400 });

  const guarded = guardPath(body.data.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });

  const agentRuntime = new AgentRuntime();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const writer = createSafeSseWriter(controller, req.signal);
      let terminalEventSeen = false;
      const send = (event: AgentSSEEvent) => {
        if (event.type === 'agent_done' || event.type === 'agent_error') {
          terminalEventSeen = true;
        } else if (event.type === 'structured_event' && event.event.type === 'run.completed') {
          terminalEventSeen = true;
        }
        writer.write(encodeSseEvent(event));
      };
      const headless = isHeadlessClient(req.headers.get(CLIENT_KIND_HEADER));
      // This is the run at work again, so it is on the list of active runs: a restart that waits for that list to empty cut it off.
      const { runId } = body.data;
      const mine = !listActiveRuns().some((run) => run.runId === runId);
      if (mine) trackRun(runId, { projectName: body.data.projectName, headless });
      const detach = attachClient(runId);
      req.signal.addEventListener('abort', detach, { once: true });
      try {
        // As for the run itself, leaving the page does not stop the check: it can take minutes, and the person has already said
        // "Keep". Stop reaches it through the run's own registry. A command-line client cannot come back, so its check ends with it.
        await agentRuntime.resumeValidation(
          { ...body.data, projectRoot: guarded.resolved },
          send,
          headless ? req.signal : longTimeout(maxRunMs()),
        );
      } catch (error) {
        const message = toPublicError(error, 'Validation could not run.').message;
        if (!terminalEventSeen) {
          terminalEventSeen = true;
          writer.write(encodeSseEvent({ type: 'agent_error', message, recoverable: true }));
        }
      } finally {
        detach();
        if (mine) untrackRun(runId);
        if (!terminalEventSeen) {
          writer.write(
            encodeSseEvent({
                type: 'agent_error',
                message: 'The validation stream ended without a terminal completion event.',
                recoverable: true,
            }),
          );
        }
        writer.close();
      }
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
  });
}
