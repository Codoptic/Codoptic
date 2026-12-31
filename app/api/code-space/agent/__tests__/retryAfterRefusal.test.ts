import { expect, it, vi } from 'vitest';

vi.mock('@/lib/code-space/runtime/agentRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/code-space/runtime/agentRuntime')>();
  class FakeRuntime {
    async run(_request: unknown, emit: (event: { type: string; summary?: string; filesChanged?: string[] }) => void) {
      emit({ type: 'agent_done', summary: 'done', filesChanged: [] });
    }
  }
  return { ...actual, AgentRuntime: FakeRuntime };
});

const send = async (endpoint: string) => {
  const { POST } = await import('../route');
  const res = await POST(new Request('http://127.0.0.1:3000/api/code-space/agent', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'retry-after-refusal' },
    body: JSON.stringify({ projectRoot: process.cwd(), projectName: 'p', sessionId: 's', providerId: 'openai', model: 'm', endpoint, messages: [{ role: 'user', content: 'hi' }], mode: 'code' }),
  }) as never);
  await res.text();
  return res.status;
};

it('takes the retry of a message whose first try was refused, and then refuses a second copy', async () => {
  expect(await send('http://169.254.169.254/v1')).toBe(400);
  expect(await send('http://127.0.0.1:9/v1')).toBe(200);
  expect(await send('http://127.0.0.1:9/v1')).toBe(409);
});
