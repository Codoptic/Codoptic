import { describe, expect, it } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { redactOutgoing } from '../redactOutgoing';

const key = 'nvapi-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3';

describe('redactOutgoing', () => {
  it('scrubs a key quoted in an agent_error message', () => {
    const out = redactOutgoing({ type: 'agent_error', message: `401 Incorrect API key provided: ${key}`, recoverable: true });
    expect(JSON.stringify(out)).not.toContain(key);
    expect(out).toMatchObject({ type: 'agent_error', recoverable: true });
  });

  it('scrubs status title and detail but leaves other events untouched', () => {
    const status = { id: 's', title: 'Provider said', detail: `bad key ${key}`, status: 'warning', createdAt: 1 };
    const out = redactOutgoing({ type: 'agent_status', status } as never);
    expect(JSON.stringify(out)).not.toContain(key);
    const done: AgentSSEEvent = { type: 'agent_done', summary: 'ok', filesChanged: [] };
    expect(redactOutgoing(done)).toBe(done);
  });
});
