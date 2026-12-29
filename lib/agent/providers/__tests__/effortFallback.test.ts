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
    expect(effortRefusedBy('freerouter', session.model)).toBe(true);

    sent = [];
    await run('high');
    expect(sent).toEqual([undefined]);
  });

  it('is not remembered when the retry fails too', async () => {
    script('400', '400');
    await expect(run('high')).rejects.toThrow();
    expect(effortRefusedBy('freerouter', session.model)).toBe(false);
  });

  it('sends nothing for Off', async () => {
    script('ok');
    await run('off' as never);
    expect(sent).toEqual([undefined]);
  });
});
