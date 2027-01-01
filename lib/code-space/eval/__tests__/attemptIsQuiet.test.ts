import { describe, expect, it, vi } from 'vitest';

// B10: a comparison run is hidden from sessions, Needs you, notifications and alerts the way the best-of tries are. The attempt
// passes the runtime the comparison marker, and the marker is the one the app's filters read.
const calls: Array<{ options: unknown }> = [];
vi.mock('../../runtime/agentRuntime', () => ({
  AgentRuntime: class {
    async run(_request: unknown, _emit: unknown, _signal: unknown, options: unknown) {
      calls.push({ options });
    }
  },
}));

describe('B10: an attempt is a hidden comparison run', () => {
  it('passes a comparison marker to the runtime', async () => {
    const { runtimeAttempt } = await import('../runAttempt');
    const attempt = runtimeAttempt({ providerId: 'freerouter', model: 'x' }, { kind: 'skill', name: 's' });
    await attempt({ dir: (await import('node:os')).tmpdir(), version: 'v', input: 'i', signal: new AbortController().signal }).catch(() => undefined);
    expect(calls.length).toBe(1);
    const options = calls[0]!.options as { comparisonId?: string };
    expect(typeof options.comparisonId).toBe('string');
    expect(options.comparisonId!.startsWith('eval-')).toBe(true);
  });
});
