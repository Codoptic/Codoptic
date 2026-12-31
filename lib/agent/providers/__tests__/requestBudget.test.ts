import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithToolsStream } from '../index';
import { FallbackProvider, resetFallbackBreakers } from '../fallback';
import { resetKeyPools } from '../keyPool';
import { OpenAICompatibleProvider } from '../openaiCompatibleProvider';
import { MODEL_CALL_REQUESTS, RetryBudget } from '../requestBudget';
import type { ChatWithToolsStreamEvent } from '../types';

// One model call sends at most MODEL_CALL_REQUESTS requests, whatever the number of keys. The fetch stub is the network
// boundary: it counts every request the real provider code sends. Waits are virtual time.

const sse = (frames: string[]) => {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const answer = () => sse([`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`, 'data: [DONE]\n\n']);

type Failure = '503' | '429' | '429+5s' | 'refused';
function failing(kind: Failure) {
  return (): Promise<Response> => {
    if (kind === 'refused') return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
    if (kind === '503') return Promise.resolve(new Response('upstream busy', { status: 503 }));
    if (kind === '429') return Promise.resolve(new Response('rate limited', { status: 429 }));
    return Promise.resolve(new Response('rate limited', { status: 429, headers: { 'retry-after': '5' } }));
  };
}

const KEY_ENVS = ['DEEPSEEK_API_KEY_1', 'DEEPSEEK_API_KEY_2', 'DEEPSEEK_API_KEY_3'];
const session = { id: 'deepseek', model: 'deepseek-chat', apiKey: '' } as never;
const messages = [{ role: 'user', content: 'hi' }] as never;

function setKeys(count: number) {
  KEY_ENVS.forEach((name, i) => {
    if (i < count) process.env[name] = `sk-test-${i + 1}`;
    else delete process.env[name];
  });
}

beforeEach(() => {
  setKeys(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setKeys(0);
  resetKeyPools();
  resetFallbackBreakers();
});

async function countedCall(keys: number, kind: Failure) {
  setKeys(keys);
  resetKeyPools();
  let requests = 0;
  vi.stubGlobal('fetch', vi.fn(async () => {
    requests += 1;
    return failing(kind)();
  }));
  vi.useFakeTimers();
  const drain = async () => {
    for await (const event of chatTurnWithToolsStream(session, messages, [], { toolChoice: 'auto' })) void event;
  };
  const outcome = drain().then(() => null, (error: unknown) => error);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  const error = await outcome;
  return { requests, error: error as Error | null };
}

describe('one model call sends at most MODEL_CALL_REQUESTS requests', () => {
  const kinds: Failure[] = ['503', '429', '429+5s', 'refused'];
  for (const keys of [1, 3]) {
    for (const kind of kinds) {
      it(`${keys} key(s), ${kind}: exactly ${MODEL_CALL_REQUESTS} requests, then it stops`, async () => {
        const { requests, error } = await countedCall(keys, kind);
        expect(error).not.toBeNull();
        expect(requests).toBe(MODEL_CALL_REQUESTS);
      });
    }
  }
});

describe('a provider with several keys still tries each key at once', () => {
  it('a 429 on key 1 is followed by keys 2 and 3 in the same round', async () => {
    setKeys(3);
    resetKeyPools();
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const auth = String((init.headers as Record<string, string>).Authorization);
      seen.push(auth);
      if (auth.endsWith('-1')) return new Response('rate limited', { status: 429 });
      return answer();
    }));
    const events: ChatWithToolsStreamEvent[] = [];
    for await (const event of chatTurnWithToolsStream(session, messages, [], { toolChoice: 'auto' })) events.push(event);
    expect(seen.slice(0, 2)).toEqual(['Bearer sk-test-1', 'Bearer sk-test-2']);
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'ok' } });
  });
});

describe('the budget is shared with a fallback leg', () => {
  class Leg extends OpenAICompatibleProvider {
    readonly id = 'deepseek' as never;
    readonly name = 'Leg';
  }
  class Backup extends OpenAICompatibleProvider {
    readonly id = 'deepseek' as never;
    readonly name = 'Backup';
  }

  it('the primary keeps one request back, so a fallback still gets to answer', async () => {
    let primaryRequests = 0;
    let fallbackRequests = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const auth = String((init.headers as Record<string, string>).Authorization);
      if (auth.includes('primary')) {
        primaryRequests += 1;
        return new Response('upstream busy', { status: 503 });
      }
      fallbackRequests += 1;
      return answer();
    }));
    const primary = new Leg({ apiKey: 'primary-1' }, 'https://primary.invalid/v1', { poolId: 'deepseek' } as never);
    const backup = new Backup({ apiKey: 'backup-1' }, 'https://backup.invalid/v1', { poolId: 'mistral' } as never);
    const chain = new FallbackProvider({ provider: primary, mapModel: (m) => m }, { provider: backup, mapModel: (m) => m });
    const budget = new RetryBudget(2);
    const events: ChatWithToolsStreamEvent[] = [];
    for await (const event of chain.chatWithToolsStream({ model: 'm', messages, tools: [], budget } as never)) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: 'final', turn: { text: 'ok' } });
    expect(primaryRequests).toBe(1);
    expect(fallbackRequests).toBe(1);
    expect(budget.remaining()).toBe(0);
  });
});

describe('RetryBudget', () => {
  it('a view that keeps requests back never spends them', () => {
    const budget = new RetryBudget(3);
    const primary = budget.keepingBack(1);
    expect(primary.take()).toBe(true);
    expect(primary.take()).toBe(true);
    expect(primary.take()).toBe(false);
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
  });
});

describe('a refused request is not sent again without streaming', () => {
  it('a 404 is sent once, not again as a non-streamed call', async () => {
    setKeys(3);
    resetKeyPools();
    let requests = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      requests += 1;
      return new Response('model not found', { status: 404 });
    }));
    vi.useFakeTimers();
    const outcome = (async () => {
      for await (const event of chatTurnWithToolsStream(session, messages, [], { toolChoice: 'auto' })) void event;
    })().then(() => null, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await outcome).not.toBeNull();
    expect(requests).toBe(1);
  });
});
