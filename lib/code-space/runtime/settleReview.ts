import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { loadPendingValidation } from './pendingValidation';
import { ResumeValidationRequestSchema, type ResumeValidationRequest } from './run/schemas';
import { trackRun, untrackRun } from './runClients';
import { noteAwayRun, readContinuation } from './sessionContinuation';

export type ReviewDecision = 'confirm' | 'cancel';
type Resume = (request: ResumeValidationRequest, emit: (event: AgentSSEEvent) => void) => Promise<void>;

const resumeRun: Resume = async (request, emit) => {
  const { AgentRuntime } = await import('./agentRuntime');
  await new AgentRuntime().resumeValidation(request, emit);
};

/**
 * "Keep these changes?" answered away from the page. Keeping answers as soon as the files are written, because the checks
 * take minutes and their result has an alert of its own. An open page finds the note and follows the run from there.
 */
export async function settleReview(sessionId: string, runId: string, decision: ReviewDecision, resume: Resume = resumeRun): Promise<string> {
  const [pending, saved] = await Promise.all([loadPendingValidation(runId), readContinuation(sessionId, runId)]);
  if (!pending) return 'Nothing was changed. Those changes were already decided.';
  if (!saved) return 'Nothing was changed. The conversation has moved on since that message.';
  const { request } = saved;
  const body = ResumeValidationRequestSchema.parse({
    runId,
    projectRoot: request.projectRoot,
    projectName: request.projectName,
    model: request.model,
    providerId: request.providerId,
    endpoint: request.endpoint,
    decision,
  });
  let said = '';
  return new Promise<string>((resolve) => {
    const emit = (event: AgentSSEEvent) => {
      if (event.type === 'text_delta') said += event.delta;
      else if (event.type === 'file_applied') resolve('The changes are written. The project’s checks are running now.');
      else if (event.type === 'agent_error') resolve(`Nothing was changed. ${event.message}`);
      else if (event.type === 'structured_event' && event.event.type === 'run.created') {
        trackRun(runId, { projectName: request.projectName, headless: false });
        void noteAwayRun({
          sessionId, fromRunId: runId, runId, startedAt: Date.now(), decision, sequence: event.event.sequence,
          text: decision === 'confirm' ? 'You kept the changes from your phone or by email.' : 'You dropped the changes from your phone or by email.',
        }).catch(() => undefined);
      }
    };
    void resume(body, emit)
      .then(() => resolve(said.trim() || 'Done.'), (error: unknown) => resolve(`Nothing was changed. ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => untrackRun(runId));
  });
}
