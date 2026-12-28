/** Background turns use the cheaper cloud route only when the turn is not private; private turns stay on this Mac. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderSession } from '@/lib/agent/providers';
import { getProviderDefaultModel, getProviderFastModel } from '@/lib/agent/utils/provider-models';
import { cloudSession, inBackground, ticModel } from '../model';

const seen = vi.hoisted(() => ({ sessions: [] as ProviderSession[] }));

vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithToolsStream: async function* (session: ProviderSession) {
    seen.sessions.push(session);
    yield { type: 'final', turn: { text: 'ok', toolCalls: [], stopReason: 'end_turn' } };
  },
}));
vi.mock('@/lib/agent/providers/credentials', () => ({ resolveProviderApiKey: () => 'test-key' }));

const savedFast = process.env.FREE_ROUTER_FAST_MODEL;
const local: ProviderSession = { id: 'local', model: 'local-model', endpoint: 'http://127.0.0.1:8097/v1', apiKey: '', thinking: false };

beforeEach(() => {
  seen.sessions.length = 0;
  delete process.env.FREE_ROUTER_FAST_MODEL;
});

afterEach(() => {
  if (savedFast === undefined) delete process.env.FREE_ROUTER_FAST_MODEL; else process.env.FREE_ROUTER_FAST_MODEL = savedFast;
});

const model = () => ticModel({ local: async () => local, cloud: (background) => cloudSession(background) });
const messages = [{ role: 'user', content: 'hello' }] as never;

describe('model choice for background turns', () => {
  it('uses the fast route for a background turn that is not private', async () => {
    await inBackground(() => model()(messages, [], { private: false }));
    expect(seen.sessions[0]?.model).toBe(getProviderFastModel('freerouter', getProviderDefaultModel('freerouter')));
    expect(seen.sessions[0]?.endpoint).toBeUndefined();
  });

  it('keeps the default model for a turn in the foreground', async () => {
    await model()(messages, [], { private: false });
    expect(seen.sessions[0]?.model).toBe(getProviderDefaultModel('freerouter'));
  });

  it('keeps a private background turn on the local model', async () => {
    const turn = await inBackground(() => model()(messages, [], { private: true }));
    expect(turn.text).toBe('ok');
    expect(seen.sessions[0]).toBe(local);
  });

  it('uses the environment fast model when one is set', async () => {
    process.env.FREE_ROUTER_FAST_MODEL = 'example/fast-one';
    await inBackground(() => model()(messages, [], { private: false }));
    expect(seen.sessions[0]?.model).toBe('example/fast-one');
  });
});
