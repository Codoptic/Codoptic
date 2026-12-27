// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/alerts/channels', () => ({ notifyMac: vi.fn(async () => undefined) }));
const { ActSchema, StartSchema } = await import('../actions');
const requestId = 'request-12345678';

describe('what a phone may ask for, beyond the basics', () => {
  it('accepts compact, watch and stop-one-task, each with its own fields only', () => {
    expect(ActSchema.safeParse({ do: 'compact', requestId, runId: 'r', focus: 'keep the tests' }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'watch', requestId, sessionId: 's', on: true }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'task_stop', requestId, runId: 'r', task: 'command:abc' }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'watch', requestId, sessionId: 's', on: true, runId: 'r' }).success).toBe(false);
    expect(ActSchema.safeParse({ do: 'task_stop', requestId, runId: 'r', task: '' }).success).toBe(false);
  });

  it('starts on a branch only by a name that is short and typed, and never by a path', () => {
    const base = { requestId, project: 'p1', prompt: 'do it', mode: 'code' };
    expect(StartSchema.safeParse({ ...base, branch: { name: 'feat/csv', create: false } }).success).toBe(true);
    expect(StartSchema.safeParse({ ...base, branch: { name: 'x'.repeat(201), create: true } }).success).toBe(false);
    expect(StartSchema.safeParse({ ...base, branch: { name: '/etc', create: false, path: '/x' } }).success).toBe(false);
    expect(StartSchema.safeParse(base).success).toBe(true);
  });
});
