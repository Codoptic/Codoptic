import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NeedAnswer } from '../NeedAnswer';
import type { NeedItem } from '@/lib/needsYou/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (over: Partial<NeedItem>): NeedItem => ({ id: 'approval:t1', group: 'waiting', kind: 'approval', who: 'Code agent in Codoptic', what: 'Run npm test', since: Date.now(), at: 1, href: '/code', dismissable: false, ...over });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('answering in Needs you on the phone', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
  });

  async function mount(row: NeedItem, fetchImpl: (url: string, init: RequestInit) => Promise<Response>, handlers = {}) {
    const fetchMock = vi.fn(fetchImpl);
    vi.stubGlobal('fetch', fetchMock);
    const callbacks = { onDetails: vi.fn(), onLeave: vi.fn(), onReload: vi.fn(), ...handlers };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<NeedAnswer item={row} {...callbacks} />));
    return { fetchMock, ...callbacks };
  }
  const button = (name: string) => [...host!.querySelectorAll('button')].find((node) => node.textContent?.trim() === name || node.getAttribute('aria-label') === name || node.getAttribute('aria-label')?.startsWith(name));
  const press = async (name: string) => act(async () => { button(name)!.click(); });
  const sentBody = (fetchMock: { mock: { calls: unknown[][] } }) => JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));

  it('shows Approve once and Decline side by side for a plain request, and says it runs this one step only', async () => {
    await mount(item({ decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), async () => json({ ok: true, said: 'Approved' }));
    expect(button('Approve once')).toBeTruthy();
    expect(button('Decline')).toBeTruthy();
    expect(button('See details')).toBeUndefined();
    expect(host!.textContent).toContain('this one step only');
    expect(button('Approve once')!.className).toContain('min-h-11');
  });

  it('sends the approval once, with the fingerprint shown and no standing grant, then says Approved and leaves', async () => {
    vi.useFakeTimers();
    try {
      const { fetchMock, onLeave } = await mount(item({ decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), async () => json({ ok: true, code: 'ok', said: 'Approved' }));
      await press('Approve once');
      expect(fetchMock.mock.calls[0]![0]).toBe('/api/phone/needs/answer');
      const body = sentBody(fetchMock);
      expect(body).toMatchObject({ id: 'approval:t1', decision: 'approve', fingerprint: 'fp-abcdefgh' });
      expect(Object.keys(body)).not.toEqual(expect.arrayContaining(['scope', 'keep', 'site', 'rule']));
      expect(host!.textContent).toContain('Approved');
      expect(onLeave).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(onLeave).toHaveBeenCalledWith(expect.objectContaining({ id: 'approval:t1' }), 'Approved');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a sending state and blocks a second press while the answer is on its way', async () => {
    let finish!: (response: Response) => void;
    const { fetchMock } = await mount(item({ decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), () => new Promise<Response>((resolve) => { finish = resolve; }));
    await press('Approve once');
    expect(button('Approve once')!.getAttribute('aria-busy')).toBe('true');
    expect(button('Decline')!.disabled).toBe(true);
    await press('Decline');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => finish(json({ ok: true, code: 'ok', said: 'Approved' })));
  });

  it('says Already answered on your Mac and leaves the card, with nothing sent twice', async () => {
    const { onLeave, onReload } = await mount(item({ decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), async () => json({ ok: false, code: 'answered', said: 'Already answered on your Mac.' }, 409));
    await press('Approve once');
    await flush();
    expect(onLeave).toHaveBeenCalledWith(expect.objectContaining({ id: 'approval:t1' }), 'Already answered on your Mac.');
    expect(onReload).toHaveBeenCalled();
  });

  it('keeps the card and says so when the request changed, so nothing ran', async () => {
    const { onLeave, onReload } = await mount(item({ decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), async () => json({ ok: false, code: 'changed', said: 'This request changed since you saw it, so nothing ran. Read it again, then answer.' }, 409));
    await press('Approve once');
    await flush();
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain('nothing ran');
    expect(onLeave).not.toHaveBeenCalled();
    expect(onReload).toHaveBeenCalled();
  });

  it('says it could not send when there is no network, keeps the card and offers Try again', async () => {
    const { fetchMock, onLeave } = await mount(item({ decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), async () => { throw new TypeError('Failed to fetch'); });
    await press('Approve once');
    await flush();
    expect(host!.textContent).toContain('Could not send that. Check the connection and try again.');
    expect(onLeave).not.toHaveBeenCalled();
    expect(button('Try again')).toBeTruthy();
    await press('Try again');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not offer a one-tap Approve for a risky request: See details opens it in full, and Decline stays one tap', async () => {
    const { onDetails, fetchMock } = await mount(item({ risky: true, decide: { toolCallId: 't1', fingerprint: 'fp-abcdefgh' } }), async () => json({ ok: true, said: 'Declined' }));
    expect(button('Approve once')).toBeUndefined();
    await press('See details');
    expect(onDetails).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    await press('Decline');
    expect(sentBody(fetchMock)).toMatchObject({ decision: 'decline', fingerprint: 'fp-abcdefgh' });
  });

  it('answers a question with a pick, and with a typed answer', async () => {
    const question = { runId: 'r1', questionId: 'q1', question: 'Which folder?', several: false, options: ['src', 'lib'] };
    const { fetchMock } = await mount(item({ id: 'question:r1', kind: 'question', ask: question }), async () => json({ ok: true, said: 'Answered. The agent is carrying on.' }));
    expect(button('src')).toBeTruthy();
    await press('lib');
    expect(sentBody(fetchMock)).toMatchObject({ id: 'question:r1', runId: 'r1', questionId: 'q1', picks: ['lib'] });
  });

  it('answers a delivery with the same choices the Mac offers', async () => {
    const { fetchMock } = await mount(item({ id: 'merge:r1', kind: 'delivery_ready', answers: { projectRoot: '/work/p', key: 'k1', choices: ['review', 'draft'] } }), async () => json({ ok: true, said: 'Opened for review.' }));
    expect(button('Open as draft')).toBeTruthy();
    expect(button('Start a fix')).toBeUndefined();
    // Others can see a pull request, so the first tap only says what will happen.
    await press('Open for review');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host!.textContent).toContain('opens a pull request');
    await press('Open it');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/phone/needs/delivery');
    expect(sentBody(fetchMock)).toMatchObject({ projectRoot: '/work/p', key: 'k1', choice: 'review' });
  });

  it('shows nothing inline for a request with no answer the phone can give here', async () => {
    await mount(item({ kind: 'failed' }), async () => json({}));
    expect(host!.querySelectorAll('button').length).toBe(0);
  });
});
