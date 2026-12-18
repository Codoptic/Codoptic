import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { redactSecretText } from '@/lib/security/secrets';

/**
 * Provider and tool errors can quote the credential they were called with ("Incorrect API key provided:
 * sk-..."). Error and status text is the part of the stream built from such messages, so it is scrubbed
 * before it reaches the browser; structured events are already redacted by the event store.
 */
export function redactOutgoing(event: AgentSSEEvent): AgentSSEEvent {
  if (event.type === 'agent_error') return { ...event, message: redactSecretText(event.message) };
  if (event.type === 'agent_status') {
    const status = event.status as { title?: string; detail?: string };
    return { ...event, status: { ...event.status, ...(status.title ? { title: redactSecretText(status.title) } : {}), ...(status.detail ? { detail: redactSecretText(status.detail) } : {}) } } as AgentSSEEvent;
  }
  return event;
}
