/**
 * The real agent turn for an improve goal: one ordinary Code-mode run in the try's own folder, through AgentRuntime.run, as other
 * goals' turns are. The run gets its own session id, so it does not attach to the improve goal's record. An error the run emits
 * is returned as a failure, which the loop treats as an outage (the round is not counted against the change).
 */
import { AgentRuntime } from './agentRuntime';
import type { RunTry } from './run/improveDriver';
import type { AgentRuntimeRequest } from './run/schemas';

export type TryBase = Pick<AgentRuntimeRequest, 'projectName' | 'model' | 'providerId' | 'apiKey'> & Partial<Pick<AgentRuntimeRequest, 'autonomy' | 'thinking' | 'effort'>>;

export function runtimeTry(base: TryBase): RunTry {
  return async ({ sessionId, folder, prompt, signal, onText }) => {
    let failure: string | null = null;
    await new AgentRuntime().run(
      {
        ...base,
        sessionId,
        projectRoot: folder,
        messages: [{ role: 'user', content: prompt }],
        mode: 'code',
        openTabs: [],
        attachments: [],
        autonomy: base.autonomy ?? 'auto_safe_tools',
      } as AgentRuntimeRequest,
      (event) => {
        if (event.type === 'text_delta') onText(event.delta, event.newMessage === true);
        if (event.type === 'agent_error' && failure === null) failure = event.message;
      },
      signal,
    );
    return failure;
  };
}
