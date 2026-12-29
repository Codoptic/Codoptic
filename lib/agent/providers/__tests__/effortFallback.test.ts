import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithToolsStream, type ProviderSession } from '../index';
import { FreeRouterProvider } from '../freerouter';
import { effortRefusedBy, forgetEffortRefusals } from '../effort';
import type { ChatWithToolsStreamEvent } from '../types';

// A model that refuses the effort setting with a 400 is asked again once without it, and is not sent it again.
const session: ProviderSession = { id: 'freerouter', model: 'openai/gpt-oss-120b', apiKey: 'k' };
const final: ChatWithToolsStreamEvent = { type: 'final', turn: { text: 'ok', toolCalls: [], stopReason: 'end_turn' } } as ChatWithToolsStreamEvent;

let sent: Array<string | undefined>;

function script(...outcomes: Array<'ok' | '400'>) {
  vi.spyOn(FreeRouterProvider.prototype, 'chatWithToolsStream').mockImplementation(((params: { effort?: string }) => {
    sent.push(params.effort);
    const outcome = outcomes.shift() ?? 'ok';
    return (async function* () {
      if (outcome === 'ok') {
        yield final;
        return;
      }
      throw Object.assign(new Error('reasoning_effort is not supported by this model'), { status: 400 });
    })();
  }) as never);
  // Stops the non-streamed fallback from going to the network: a 400 is not retried.
  vi.spyOn(FreeRouterProvider.prototype, 'chatWithTools').mockRejectedValue(Object.assign(new Error('no network in tests'), { status: 400 }));
}

async function run(effort?: 'high') {
  const statuses: string[] = [];
  for await (const event of chatTurnWithToolsStream(session, [{ role: 'user', content: 'hi' }], [], { effort, usage: false })) {
    if (event.type === 'status') statuses.push(event.message);
  }
  return statuses;
}

beforeEach(() => {
  forgetEffortRefusals();
  sent = [];
});
afterEach(() => vi.restoreAllMocks());

describe('a model that refuses the effort setting', () => {
  it('is asked again without it, says so, and is not sent the setting again', async () => {
    script('400', 'ok', 'ok');
    const statuses = await run('high');
    expect(sent).toEqual(['high', undefined]);
    expect(statuses.join(' ')).toContain('does not take the high effort setting');
    expect(effortRefusedBy('freerouter', session.model, 'level')).toBe(true);

    sent = [];
    await run('high');
    expect(sent).toEqual([undefined]);
  });

  it('is not remembered when the retry fails too', async () => {
    script('400', '400');
    await expect(run('high')).rejects.toThrow();
    expect(effortRefusedBy('freerouter', session.model, 'level')).toBe(false);
  });

  it('passes Off on to the provider, which sends only the model\'s own off form', async () => {
    script('ok');
    await run('off' as never);
    expect(sent).toEqual(['off']);
  });

  it('keeps a refused Off apart from the levels, which still go to that model', async () => {
    script('400', 'ok', 'ok');
    await run('off' as never);
    expect(effortRefusedBy('freerouter', session.model, 'off')).toBe(true);
    expect(effortRefusedBy('freerouter', session.model, 'level')).toBe(false);
    sent = [];
    await run('high');
    expect(sent).toEqual(['high']);
  });
});

describe('the non-streamed fallback carries the level', () => {
  it('sends the level to the provider call, and retries without it on a 400', async () => {
    const seen: Array<string | undefined> = [];
    vi.spyOn(FreeRouterProvider.prototype, 'chatWithTools').mockImplementation((async (params: { effort?: string }) => {
      seen.push(params.effort);
      if (seen.length === 1) throw Object.assign(new Error('reasoning_effort is not supported'), { status: 400 });
      return { text: 'ok', toolCalls: [], stopReason: 'end_turn' };
    }) as never);
    const { chatTurnWithTools } = await import('../index');
    await chatTurnWithTools(session, [{ role: 'user', content: 'hi' }], [], { effort: 'high', usage: false });
    expect(seen).toEqual(['high', undefined]);
    expect(effortRefusedBy('freerouter', session.model, 'level')).toBe(true);
  });
});
