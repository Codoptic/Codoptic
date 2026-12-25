import { toPublicError } from '@/lib/code-space/runtime/publicErrors';
import { clampAutonomy, clampScaleProfile } from '@/lib/code-space/runtime/autonomyCeiling';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { goalFromRequest, goalTimeLeft, loadGoal } from '@/lib/code-space/runtime/goalStore';
import { AgentRuntime, AgentRuntimeRequestSchema, type AgentRuntimeRequest } from '@/lib/code-space/runtime/agentRuntime';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { ContextGraphEngine, type ContextGraphResult } from '@/lib/code-space/runtime/contextGraphEngine';
import { PlanningEngine } from '@/lib/code-space/runtime/planningEngine';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { encodeSseEvent } from '@/lib/code-space/runtime/events';
import { guardPath } from '@/lib/security/pathGuard';
import { refuseRepeatedSubmission } from '@/lib/code-space/runtime/idempotencyKeys';
import { attachClient, CLIENT_KIND_HEADER, isHeadlessClient, trackRun, untrackRun } from '@/lib/code-space/runtime/runClients';
import { buildPlanImplementationPrompt, extractBuildPlanPath } from '@/lib/code-space/planBuild';
import { createSafeSseWriter, SSE_KEEPALIVE_FRAME, SSE_KEEPALIVE_MS } from '@/lib/code-space/runtime/safeSseWriter';
import { redactSecretText } from '@/lib/security/secrets';
import { redactOutgoing } from '@/lib/code-space/runtime/redactOutgoing';
import { appendDiagramsToMessages, splitAttachments } from '@/lib/code-space/mentions/diagramMentions';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';

export { buildPlanImplementationPrompt, extractBuildPlanPath };

export const runtime = 'nodejs';


const BodySchema = AgentRuntimeRequestSchema.extend({
  enableThinking: z.boolean().optional(),
  localTemperature: z.number().min(0).max(2).optional(),
  localContextLength: z.number().int().positive().optional(),
});

export type ContextSearchResult = ContextGraphResult;

export async function collectProjectContext(
  root: string,
  prompt: string,
  openTabs: string[],
  attachments: Array<{ kind: 'file' | 'folder'; relativePath: string; displayName?: string }> = [],
): Promise<ContextGraphResult> {
  return new ContextGraphEngine().collectProjectContext(root, prompt, { openTabs, attachments });
}

export async function buildPlan(
  mode: CodeSpaceAgentMode,
  _intents: string[],
  prompt: string,
  context?: ContextGraphResult,
  ..._rest: unknown[]
): Promise<string[]> {
  if (!context?.files.length) return [];
  return new PlanningEngine().buildOutline(mode === 'ask' || mode === 'plan' || mode === 'code' ? mode : 'code', prompt, context).planItems;
}

export async function buildClarifyingQuestions(..._args: unknown[]): Promise<CodeSpaceClarifyingQuestion[]> {
  return [];
}

export function buildStrategyDocument({
  projectName,
  prompt,
  context,
  validation,
}: {
  projectName: string;
  prompt: string;
  context: ContextGraphResult;
  validation: { commands: Array<{ command: string; reason: string; kind?: string }>; packageManager?: string | null };
  codeMode?: boolean;
  answers?: unknown[];
  workflowOutline?: unknown;
}): string {
  return new PlanningEngine().buildPlanArtifact({
    projectName,
    prompt,
    context,
    validationCommands: validation.commands.map((command) => ({
      kind: 'test',
      command: command.command.split(' ')[0] ?? command.command,
      args: command.command.split(' ').slice(1),
      reason: command.reason,
    })),
  });
}

/** Upper bound on one run's wall-clock time (CODE_SPACE_MAX_RUN_MS, default 2h) now that a run outlives its request. */
function maxRunMs(): number {
  const value = Number(process.env.CODE_SPACE_MAX_RUN_MS);
  return Number.isFinite(value) && value >= 60_000 ? value : 2 * 60 * 60 * 1000;
}

/** How long this run may work: the goal's time when it sets one or continues one, else the server's limit. */
async function runTimeMs(request: AgentRuntimeRequest): Promise<number> {
  const asked = goalFromRequest(request);
  if (asked) return asked.maxMs;
  const goal = request.mode === 'code' ? await loadGoal(request.sessionId) : null;
  return goal?.status === 'waiting' ? Math.max(maxRunMs(), goalTimeLeft(goal)) : maxRunMs();
}

export async function POST(req: NextRequest) {
  const read = await readJsonBody(req, BODY_LIMITS.agentRun);
  if (!read.ok) return read.response;
  const body = BodySchema.safeParse(read.value);
  if (!body.success) return Response.json({ error: body.error.message }, { status: 400 });

  const guarded = guardPath(body.data.projectRoot);
  if (!guarded.ok) return Response.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });

  // A retried submission with the same Idempotency-Key is refused while the first is remembered (double-submit guard).
  const repeated = refuseRepeatedSubmission(req);
  if (repeated) return repeated;

  // The run sends the API key to this endpoint, so it must be a plain http(s) model host: a link-local or
  // cloud-metadata address is refused, as for browser previews (audit API-5). Loopback stays allowed for local models.
  if (body.data.endpoint) {
    const endpoint = checkOutboundModelUrl(body.data.endpoint);
    if (!endpoint.ok) return Response.json({ error: `Model endpoint refused: ${endpoint.error}` }, { status: 400 });
  }

  // Operator ceiling (CODE_SPACE_MAX_AUTONOMY): the browser may ask for less trust, never more.
  const autonomy = clampAutonomy(body.data.autonomy);
  const scale = clampScaleProfile(body.data.scaleProfile);
  const clampNote = autonomy.clamped || scale.clamped ? `This server limits autonomy to "${autonomy.ceiling}", so the requested level was lowered.` : null;
  // Diagram attachments travel in the prompt as data; file and folder paths go to the context engine.
  const split = splitAttachments(body.data.attachments);
  const runRequest = {
    ...body.data,
    messages: appendDiagramsToMessages(body.data.messages, split.diagrams),
    attachments: split.paths,
    autonomy: autonomy.value,
    scaleProfile: scale.value,
  };

  const agentRuntime = new AgentRuntime();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const writer = createSafeSseWriter(controller, req.signal);
      const keepAlive = setInterval(() => writer.write(SSE_KEEPALIVE_FRAME), SSE_KEEPALIVE_MS);
      let terminalEventSeen = false;
      // A headless client cannot reattach, so a run it started is cancelled when no client has been attached for
      // the lease. A browser run is never cancelled by a dropped connection (see runClients.ts).
      const headless = isHeadlessClient(req.headers.get(CLIENT_KIND_HEADER));
      const watch: { runId: string | null; detach: (() => void) | null } = { runId: null, detach: null };
      const send = (raw: AgentSSEEvent) => {
        const event = redactOutgoing(raw);
        if (!watch.runId && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
          watch.runId = event.event.runId;
          trackRun(watch.runId, { projectName: runRequest.projectName ?? 'project', headless });
          watch.detach = attachClient(watch.runId);
          if (req.signal.aborted) watch.detach();
          else req.signal.addEventListener('abort', () => watch.detach?.(), { once: true });
        }
        if (event.type === 'agent_done' || event.type === 'agent_error') {
          terminalEventSeen = true;
        } else if (event.type === 'structured_event' && event.event.type === 'run.completed') {
          terminalEventSeen = true;
        }
        const sequence = event.type === 'structured_event' && typeof event.event.sequence === 'number' ? String(event.event.sequence) : undefined;
        writer.write(encodeSseEvent(event, sequence));
      };
      if (clampNote) {
        writer.write(encodeSseEvent({ type: 'agent_status', status: { id: 'autonomy-clamped', title: 'Autonomy limited by server', detail: clampNote, status: 'warning', createdAt: Date.now() } }));
      }
      try {
        // The run's lifetime is NOT the HTTP request's: a dropped connection (network blip, reload,
        // laptop sleep) must not cancel the agent mid-edit. The client reattaches through
        // /api/code-space/runs/{id}/stream with Last-Event-ID; only the cancel route (Stop) or the
        // wall-clock cap below ends a run early.
        await agentRuntime.run(
          { ...runRequest, projectRoot: guarded.resolved },
          send,
          // A goal has its own time allowance, set by the person; the server's limit is for a run without one.
          AbortSignal.timeout(await runTimeMs(runRequest)),
        );
      } catch (error) {
        const message = toPublicError(error, 'The agent request failed.').message;
        if (!terminalEventSeen) {
          terminalEventSeen = true;
          writer.write(encodeSseEvent({ type: 'agent_error', message: redactSecretText(message), recoverable: true }));
        }
      } finally {
        clearInterval(keepAlive);
        watch.detach?.();
        if (watch.runId) untrackRun(watch.runId);
        if (!terminalEventSeen) {
          writer.write(
            encodeSseEvent({
                type: 'agent_error',
                message: 'The agent stream ended without a terminal completion event.',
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
