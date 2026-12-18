import { describe, expect, it, vi } from 'vitest';

let runSignal: AbortSignal | undefined;
let release: () => void = () => {};

vi.mock('@/lib/code-space/runtime/agentRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/code-space/runtime/agentRuntime')>();
  class FakeRuntime {
    async run(_request: unknown, emit: (event: { type: string; summary?: string; filesChanged?: string[] }) => void, signal?: AbortSignal) {
      runSignal = signal;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      emit({ type: 'agent_done', summary: 'done', filesChanged: [] });
    }
  }
  return { ...actual, AgentRuntime: FakeRuntime };
});

describe('POST /api/code-space/agent', () => {
  it('does not cancel the run when the client connection drops', async () => {
    const { POST } = await import('../route');
    const controller = new AbortController();
    const req = new Request('http://127.0.0.1:3000/api/code-space/agent', {
      method: 'POST',
      signal: controller.signal,
      body: JSON.stringify({
        projectRoot: process.cwd(),
        projectName: 'p',
        sessionId: 's',
        providerId: 'openai',
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        mode: 'code',
      }),
    });
    const res = await POST(req as never);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(runSignal).toBeDefined());
    controller.abort();
    await new Promise((r) => setTimeout(r, 20));
    expect(runSignal?.aborted).toBe(false);
    release();
  });
});
