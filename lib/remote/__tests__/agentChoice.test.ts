// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  root: '',
  continueSession: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, runId: 'run:2' })),
  startDetachedRun: vi.fn(async (_input: Record<string, unknown>) => ({ ok: true as const, runId: 'run:9' })),
  record: { runId: 'run:1', sessionId: 's1', projectRoot: '', projectName: 'shop', mode: 'code', state: 'done', startedAt: 1, updatedAt: 1, turns: 0, tokens: 0, title: 'Cart', request: 'fix', answer: '', homeRoot: undefined as string | undefined, comparisonId: undefined as string | undefined },
}));
vi.mock('@/lib/code-space/runtime/sessionContinuation', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/code-space/runtime/sessionContinuation')>()), continueSession: m.continueSession }));
vi.mock('@/lib/code-space/runtime/detachedRun', () => ({ startDetachedRun: m.startDetachedRun }));
vi.mock('@/lib/code-space/runtime/runIndex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/code-space/runtime/runIndex')>()),
  listRunRecords: async () => [],
  readRunRecord: async (runId: string) => (runId === 'run:1' ? { ...m.record, projectRoot: m.root } : null),
}));
vi.mock('@/lib/code-space/runtime/projectManager', () => ({
  ProjectManager: class { async listProjects() { return [{ rootPath: m.root, name: 'shop', updatedAt: 1 }]; } },
}));
vi.mock('../inbox', async (importOriginal) => ({ ...(await importOriginal<typeof import('../inbox')>()), isLive: () => false }));

const { act, ActSchema, StartSchema, start } = await import('../actions');
const { projectIdOf } = await import('../projectId');

const requestId = 'request-12345678';
const base = { requestId, project: '', prompt: 'Fix the cart', mode: 'code' as const };

beforeEach(async () => {
  m.root = process.cwd();
  m.record.projectRoot = m.root;
  m.continueSession.mockClear();
  m.startDetachedRun.mockClear();
  base.project = projectIdOf(m.root);
});

describe('an agent on the phone', () => {
  it('is accepted on start in code mode and refused when its id is not one of the Mac\'s agents', () => {
    expect(StartSchema.safeParse({ ...base, agent: { id: 'codex', model: 'gpt-5', effort: 'high' } }).success).toBe(true);
    expect(StartSchema.safeParse({ ...base, agent: { id: 'nobody' } }).success).toBe(false);
    expect(StartSchema.safeParse({ ...base, agent: { id: 'codex', effort: 'max' } }).success).toBe(false);
  });

  it('is accepted on a reply as an agent, or as null for Codoptic\'s own, and refused when wrong', () => {
    const reply = { do: 'say', requestId, runId: 'run:1', text: 'Also add tests' };
    expect(ActSchema.safeParse({ ...reply, agent: { id: 'claude-code' } }).success).toBe(true);
    expect(ActSchema.safeParse({ ...reply, agent: null }).success).toBe(true);
    expect(ActSchema.safeParse({ ...reply }).success).toBe(true);
    expect(ActSchema.safeParse({ ...reply, agent: { id: 'own:' } }).success).toBe(false);
  });

  it('starts the run with that agent in code mode, and without one in any other mode', async () => {
    await start({ ...base, agent: { id: 'opencode', model: 'm1' } } as never);
    expect(m.startDetachedRun.mock.calls[0]?.[0]).toMatchObject({ agent: { id: 'opencode', model: 'm1' } });
    m.startDetachedRun.mockClear();
    await start({ ...base, mode: 'plan', agent: { id: 'opencode' } } as never);
    expect(m.startDetachedRun.mock.calls[0]?.[0]).not.toHaveProperty('agent');
  });

  it('passes the agent for the next message, null for Codoptic, and nothing when the reply names none', async () => {
    await act({ do: 'say', requestId, runId: 'run:1', text: 'Also add tests', agent: { id: 'codex' } }, null);
    expect(m.continueSession.mock.calls[0]?.[6]).toEqual({ setup: { autonomy: 'auto_safe_tools', agent: { id: 'codex' } } });
    await act({ do: 'say', requestId, runId: 'run:1', text: 'Back to yours', agent: null }, null);
    expect(m.continueSession.mock.calls[1]?.[6]).toEqual({ setup: { autonomy: 'auto_safe_tools', agent: null } });
    await act({ do: 'say', requestId, runId: 'run:1', text: 'Carry on' }, null);
    expect(m.continueSession.mock.calls[2]?.[6]).toEqual({ setup: { autonomy: 'auto_safe_tools' } });
  });
});
