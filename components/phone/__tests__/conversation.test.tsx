import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeedItem, RunView } from '@/lib/remote/types';
import { RunScreen } from '../RunScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const items: FeedItem[] = [
  { id: 'i1', at: 1, kind: 'you', text: 'Fix the login' },
  { id: 'i2', at: 2, kind: 'agent', text: 'Looking' },
  { id: 'i3', at: 3, kind: 'agent', text: 'Fixed it' },
];
const run = (change: Partial<RunView>): RunView => ({ runId: 'r', sessionId: 's', project: 'p', projectId: 'a'.repeat(16), title: 'T', mode: 'code', state: 'done', startedAt: 1, updatedAt: 1, turns: 1, tokens: 0, live: false, canSay: true, model: 'x/nemotron', ...change }) as RunView;

describe('an open session on the phone', () => {
  let root: Root;
  let host: HTMLDivElement;
  let bodies: Array<Record<string, unknown>>;
  const onGo = vi.fn();
  beforeEach(() => {
    bodies = [];
    localStorage.clear();
    sessionStorage.clear();
    onGo.mockClear();
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return Response.json({ ok: true, said: 'Done.' }); }
      if (url.includes('/commands')) return Response.json({ commands: [{ name: 'review-all', description: 'Mine' }] });
      if (url.includes('/find')) return Response.json({ files: [{ path: 'src/login.ts' }] });
      return Response.json({ running: [], rounds: [] });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const show = async (change: Partial<RunView> = {}) => act(async () => root.render(<RunScreen run={run(change)} feed={{ runId: 'r', items, plan: [], loaded: true }} needs={[]} live line="live" heardAt={null} held={[]} onHold={() => {}} onDiscard={() => {}} onRetry={() => {}} onBack={() => {}} onGone={() => {}} onNeed={() => {}} onSaid={() => {}} onGo={onGo} />));
  const labelled = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)];
  const named = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(label))!;
  const press = (node: Element) => act(async () => (node as HTMLButtonElement).click());
  const type = (box: Element, words: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!.call(box, words);
    (box as HTMLTextAreaElement).setSelectionRange(words.length, words.length);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const composer = () => host.querySelector('form textarea')!;
  const send = () => act(async () => void host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

  it('goes back to a message with its words ready to change, and branches after the last answer only', async () => {
    await show();
    expect(labelled('Copy')).toHaveLength(3);
    expect(labelled('Branch from here')).toHaveLength(1);
    await press(labelled('Go back here and edit')[0]!);
    const box = document.querySelector('dialog textarea') as HTMLTextAreaElement;
    expect(box.value).toBe('Fix the login');
    await type(box, 'Fix the logout');
    await press(named('Go back and send'));
    expect(bodies).toEqual([expect.objectContaining({ do: 'edit', runId: 'r', text: 'Fix the logout' })]);
  });

  it('runs a command where it is, and sends the person’s own command as words', async () => {
    await show();
    await type(composer(), '/compact keep the plan');
    await send();
    await type(composer(), '/schedule');
    await send();
    await type(composer(), '/review-all now');
    await send();
    expect(bodies).toEqual([expect.objectContaining({ do: 'compact', focus: 'keep the plan' }), expect.objectContaining({ do: 'say', text: '/review-all now' })]);
    expect(onGo).toHaveBeenCalledWith({ tab: 'more', run: null, settings: 'schedules' });
  });

  it('offers files for @ and puts the chosen one in', async () => {
    vi.useFakeTimers();
    await show();
    await type(composer(), 'look at @log');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await press(named('login.ts'));
    expect((composer() as HTMLTextAreaElement).value).toBe('look at @src/login.ts ');
    vi.useRealTimers();
  });

  it('changes how the next message works, once', async () => {
    await show();
    await press(document.querySelector('button[aria-label^="How it works from here"]')!);
    await press(named('Plan'));
    await type(composer(), 'a new page');
    await send();
    await type(composer(), 'and another');
    await send();
    expect(bodies[0]).toMatchObject({ do: 'say', mode: 'plan', text: 'a new page' });
    expect(bodies[1]).not.toHaveProperty('mode');
  });

  it('shows what still waits for a working agent, and takes one back', async () => {
    await show({ live: true, state: 'working', queued: [{ id: 'q1', text: 'use blue' }] });
    expect(document.querySelector('button[aria-label^="How it works"]')).toBeNull();
    await press(labelled('Take it back')[0]!);
    expect(bodies).toEqual([expect.objectContaining({ do: 'queued', id: 'q1', to: 'remove' })]);
  });
});
