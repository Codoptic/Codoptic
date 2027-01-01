import { goalTimeSignal } from './goalTimeLimit';
import type { EffortLevel } from '@/lib/agent/providers/effort';
import type { RunAgent } from './run/schemas';
import { randomBytes } from 'node:crypto';
import type { ToolImage } from '@/lib/agent/providers/types';
import type { AgentSSEEvent, RunRefusal } from '@/lib/code-space/agent/types';
import { redactSecretText } from '@/lib/security/secrets';

/**
 * Starts a run that no browser or client holds open, the way a scheduled run starts: no key in the request (the server's
 * own key settings supply it), review or safe as the phone stored it, and the operator's ceiling. It resolves with the run id once
 * the run exists. The run is not tied to the request that started it, so it keeps going when the caller goes away, and
 * it is not on a headless lease (runClients.ts), which would cancel it after a minute with no client attached.
 */

export interface DetachedRunInput {
  projectRoot: string;
  projectName: string;
  prompt: string;
  mode: 'ask' | 'plan' | 'code';
  goal?: { condition: string; maxHours?: number };
  /** Already checked by PicturesSchema. */
  images?: ToolImage[];
  /** A FreeRouter model the Mac offers; blank keeps the Mac's default. */
  model?: string;
  /** Let the model think before each step. */
  thinking?: boolean;
  /** How hard it thinks (effort.ts). Wins over `thinking` when set. */
  effort?: EffortLevel;
  /** The conversation that started it, when a run did. */
  startedBy?: string;
  /** The conversation to write into, for a run that carries on a workflow in its own conversation. A new one otherwise. */
  sessionId?: string;
  /** Work in the run's own copy of the project, so it does not share files with another run there. */
  ownCopy?: boolean;
  /** The branch that copy starts from (stacked on it). */
  copyFrom?: string;
  /** Another agent on this Mac that does the work. */
  agent?: RunAgent;
  /** Review each change (`suggest_only`) or keep safe edits (`auto_safe_tools`). Unset keeps the server default. */
  autonomy?: 'suggest_only' | 'auto_safe_tools';
}

export type DetachedStart = { ok: true; runId: string } | { ok: false; error: string; refusal?: RunRefusal; offerOwnCopy?: boolean };

const MESSAGE_CHARS = 500;

export function startDetachedRun(input: DetachedRunInput): Promise<DetachedStart> {
  return new Promise<DetachedStart>((resolve) => {
    let settled = false;
    const settle = (result: DetachedStart) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    (async () => {
      const [{ AgentRuntime }, { AgentRuntimeRequestSchema }, { trackRun, untrackRun }, { clampAutonomy }, { runTimeMs }, { unnamedProvider }] = await Promise.all([
        import('@/lib/code-space/runtime/agentRuntime'),
        import('@/lib/code-space/runtime/run/schemas'),
        import('@/lib/code-space/runtime/runClients'),
        import('@/lib/code-space/runtime/autonomyCeiling'),
        import('@/lib/code-space/runtime/runTimeLimit'),
        import('@/lib/health/unnamedProvider'),
      ]);
      // Full access is never taken from the caller. Review or safe may be set by the phone's own stored choice.
      const request = AgentRuntimeRequestSchema.parse({
        sessionId: input.sessionId ?? `mcp-${Date.now()}-${randomBytes(4).toString('hex')}`,
        projectRoot: input.projectRoot,
        projectName: input.projectName,
        messages: [{ role: 'user', content: input.prompt }],
        apiKey: '',
        mode: input.mode,
        autonomy: clampAutonomy(input.autonomy ?? 'auto_safe_tools').value,
        goal: input.goal,
        startedBy: input.startedBy,
        ...(input.ownCopy ? { ownCopy: true } : {}),
        ...(input.copyFrom ? { copyFrom: input.copyFrom } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.images?.length ? { images: input.images } : {}),
        // A model is one of FreeRouter's, so the provider is named with it.
        ...(input.model ? { model: input.model, providerId: 'freerouter' as const } : { providerId: unnamedProvider() }),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.thinking ? { thinking: true } : {}),
      });
      let runId: string | undefined;
      const emit = (event: AgentSSEEvent) => {
        if (!runId && event.type === 'structured_event' && event.event.type === 'run.created' && event.event.runId) {
          runId = event.event.runId;
          trackRun(runId, { projectName: input.projectName, headless: false });
          settle({ ok: true, runId });
        } else if (event.type === 'agent_error') {
          settle({ ok: false, error: redactSecretText(event.message).slice(0, MESSAGE_CHARS), ...(event.refusal ? { refusal: event.refusal } : {}), ...(event.offerOwnCopy ? { offerOwnCopy: true } : {}) });
        }
      };
      const limit = goalTimeSignal(request.sessionId, await runTimeMs(request));
      try {
        await new AgentRuntime().run(request, emit, limit.signal);
      } catch (error) {
        settle({ ok: false, error: redactSecretText(error instanceof Error ? error.message : 'The run stopped with an error.').slice(0, MESSAGE_CHARS) });
      } finally {
        limit.cancel();
        if (runId) untrackRun(runId);
        settle({ ok: false, error: 'The run ended before it started.' });
      }
    })().catch((error: unknown) => {
      // Setup can fail before the run's own try (a refused request, a module that will not load): the caller still gets an answer.
      settle({ ok: false, error: redactSecretText(error instanceof Error ? error.message : 'The run could not be started.').slice(0, MESSAGE_CHARS) });
    });
  });
}
