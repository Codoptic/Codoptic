import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TypingQueue } from '../project/terminalClient';

interface Sent { data: string; seq: number }
let sent: Sent[] = [];
let answers: Array<{ status: number; body?: Record<string, unknown> }> = [];

beforeEach(() => {
  sent = [];
  answers = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Sent;
    sent.push(body);
    const answer = answers.shift() ?? { status: 200 };
    return new Response(JSON.stringify(answer.body ?? { ok: true }), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const handlers = () => ({ onWaiting: vi.fn(), onGone: vi.fn() });

describe('the typing queue', () => {
  it('sends keys typed close together as one request, numbered in order', async () => {
    const queue = new TypingQueue('t1', 0, handlers());
    queue.type('l');
    queue.type('s');
    await wait(60);
    expect(sent).toEqual([{ data: 'ls', seq: 1 }]);
    queue.type('\n');
    await wait(60);
    expect(sent.at(-1)).toEqual({ data: '\n', seq: 2 });
  });

  it('sends a dropped request again under the same number, so it is applied once', async () => {
    const h = handlers();
    const queue = new TypingQueue('t2', 0, h);
    answers = [{ status: 500 }];
    queue.type('x');
    await wait(60);
    expect(h.onWaiting).toHaveBeenLastCalledWith(true);
    await wait(600);
    expect(sent).toEqual([
      { data: 'x', seq: 1 },
      { data: 'x', seq: 1 },
    ]);
    expect(h.onWaiting).toHaveBeenLastCalledWith(false);
  });

  it('carries on from the number the Mac is at when they differ', async () => {
    const queue = new TypingQueue('t3', 0, handlers());
    answers = [{ status: 409, body: { error: { message: 'Some typing did not arrive in order.' }, expected: 4 } }];
    queue.type('a');
    await wait(120);
    expect(sent.map((item) => item.seq)).toEqual([1, 4]);
  });

  it('stops and says so when the shell is gone', async () => {
    const h = handlers();
    const queue = new TypingQueue('t4', 0, h);
    answers = [{ status: 404, body: { error: { message: 'Gone.' } } }];
    queue.type('q');
    await wait(60);
    expect(h.onGone).toHaveBeenCalledTimes(1);
    queue.type('more');
    await wait(60);
    expect(sent).toHaveLength(1);
  });
});
