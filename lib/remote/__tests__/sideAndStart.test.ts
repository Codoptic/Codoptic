// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  thread: undefined as undefined | { root: string; providerId: string; model: string; apiKey: string; endpoint?: string; exportThread: () => unknown[] },
  slot: true,
  answer: 'The check is in login.ts.',
  streamed: [] as Array<Record<string, unknown>>,
  credentials: { apiKey: 'key', endpoint: undefined as string | undefined },
}));
vi.mock('@/lib/code-space/runtime/liveRunThreads', () => ({ getLiveRunThread: () => m.thread }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ readRunRecord: async () => null }));
vi.mock('@/lib/code-space/runtime/run/shared', () => ({ resolveProviderCredentials: async () => m.credentials }));
vi.mock('@/lib/code-space/runtime/sessionThreadStore', () => ({ loadSessionThread: async () => null }));
vi.mock('@/lib/code-space/runtime/sideQuestion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/code-space/runtime/sideQuestion')>()),
  acquireSideSlot: () => (m.slot ? () => undefined : null),
  streamSideAnswer: async (input: { session: Record<string, unknown> }) => { m.streamed.push(input.session); return m.answer; },
}));

const { askAside } = await import('../aside');
const { ActSchema, StartSchema } = await import('../actions');
const { PHONE_MODELS } = await import('../options');

const thread = { root: '/p', providerId: 'freerouter', model: 'fr-code', apiKey: 'key', exportThread: () => [{ role: 'user', content: 'fix login' }] };

describe('a side question from the phone', () => {
  beforeEach(() => {
    m.thread = { ...thread };
    m.slot = true;
    m.credentials = { apiKey: 'key', endpoint: undefined };
    m.streamed = [];
  });

  it('answers from the run without writing anything to it', async () => {
    const result = await askAside('run-1', 'Which file holds the check?');
    expect(result).toMatchObject({ ok: true, runId: 'run-1', answer: 'The check is in login.ts.' });
    expect(m.streamed).toHaveLength(1);
  });

  it('refuses when the run already has its side answers in progress', async () => {
    m.slot = false;
    expect(await askAside('run-1', 'q')).toMatchObject({ ok: false, code: 'busy' });
  });

  it('refuses when no key is set for the provider, and asks nothing of the model', async () => {
    m.credentials = { apiKey: '', endpoint: undefined };
    expect(await askAside('run-1', 'q')).toMatchObject({ ok: false, code: 'not_possible' });
    expect(m.streamed).toHaveLength(0);
  });

  it('refuses an unknown run', async () => {
    m.thread = undefined;
    expect(await askAside('missing', 'q')).toMatchObject({ ok: false, code: 'gone' });
  });

  it('takes a question of up to 1,000 characters and no more', () => {
    expect(ActSchema.safeParse({ do: 'side', requestId: 'request-12345678', runId: 'r', text: 'a'.repeat(1_000) }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'side', requestId: 'request-12345678', runId: 'r', text: 'a'.repeat(1_001) }).success).toBe(false);
  });
});

describe('model and effort when starting a run', () => {
  const base = { requestId: 'request-12345678', project: 'p1', prompt: 'Fix it', mode: 'code' } as const;

  it('takes the Mac default when neither is named', () => {
    expect(StartSchema.safeParse(base).success).toBe(true);
  });

  it('takes a model the Mac offers and a known effort', () => {
    expect(StartSchema.safeParse({ ...base, model: PHONE_MODELS[1], effort: 'deep' }).success).toBe(true);
  });

  it('refuses a model the Mac does not offer, and an unknown effort', () => {
    expect(StartSchema.safeParse({ ...base, model: 'made-up-model' }).success).toBe(false);
    expect(StartSchema.safeParse({ ...base, effort: 'full_access_local' }).success).toBe(false);
  });
});
