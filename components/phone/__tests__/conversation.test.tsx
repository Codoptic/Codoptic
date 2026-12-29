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
      if (init?.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return Response.json(url.includes('/reviews') ? { id: 'rev-1' } : { ok: true, said: 'Done.' }); }
      if (url.includes('/reviews/')) return Response.json({ review: { id: 'rev-1', projectName: 'p', title: 'Uncommitted changes', state: 'done', stage: 'Finished', files: ['a.ts'], notReviewed: [], reviewers: { asked: 1, answered: 1 }, findings: [{ title: 'Off by one', problem: 'The last item is skipped.', severity: 'high', file: 'a.ts', line: 4, ruling: 'real' }] } });
      if (url.includes('/commands')) return Response.json({ commands: [{ name: 'review-all', description: 'Mine' }] });
      if (url.includes('/recap')) return Response.json({ lines: [{ runId: 'r2', at: 2, tone: 'good', text: 'Finished: Fix login (p)' }] });
      if (url.includes('/sandbox')) return Response.json({ summary: 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project.', active: true, mode: 'on' });
      if (url.includes('/review-eval')) return Response.json({ code: 2, output: 'Put past changes in .codoptic/review-eval/cases and recorded answers in .codoptic/review-eval/recordings.json.' });
      if (url.includes('/export')) return Response.json({ name: url.includes('as=json') ? 't.json' : 't.md', text: url.includes('as=json') ? '{"title":"T"}' : '# T' });
      if (url.includes('/hooks')) return Response.json({ hooks: [], trusted: true, problem: null, unrun: [] });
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

  it('shortens the conversation up to a message after asking', async () => {
    await show();
    expect(labelled('Shorten up to here')).toHaveLength(3);
    await press(labelled('Shorten up to here')[0]!);
    await press(named('Shorten'));
    expect(bodies).toEqual([expect.objectContaining({ do: 'compact', runId: 'r', cut: { side: 'upTo', role: 'user', text: 'Fix the login' } })]);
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

  it('forks from /fork and shows /recap without sending them as words', async () => {
    await show();
    await type(composer(), '/fork');
    await send();
    expect(bodies).toEqual([expect.objectContaining({ do: 'fork', runId: 'r' })]);
    await type(composer(), '/recap');
    await send();
    await act(async () => undefined);
    expect(document.body.textContent).toContain('Finished: Fix login (p)');
    expect(bodies).toHaveLength(1);
  });

  it('opens sandbox, keybindings and debug from their commands without sending them as words', async () => {
    await show();
    await type(composer(), '/sandbox');
    await send();
    await act(async () => undefined);
    expect(document.body.textContent).toContain('Shell sandbox');
    await type(composer(), '/keybindings');
    await send();
    expect(document.body.textContent).toContain('Ctrl+B');
    await type(composer(), '/debug');
    await send();
    await act(async () => undefined);
    expect(document.body.textContent).toContain('0.1.0');
    await type(composer(), '/eval-review');
    await send();
    await act(async () => undefined);
    expect(document.body.textContent).toContain('.codoptic/review-eval/cases');
    expect(bodies).toEqual([]);
  });

  it('saves the conversation as JSON from /export json', async () => {
    const fetch = globalThis.fetch as ReturnType<typeof vi.fn>;
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:export', revokeObjectURL: () => undefined });
    await show();
    await type(composer(), '/export json');
    await send();
    await act(async () => undefined);
    expect(fetch.mock.calls.some((call) => String(call[0]).includes('/export?as=json'))).toBe(true);
    expect(bodies).toEqual([]);
  });

  it('reviews a stacked branch against the branch it sits on', async () => {
    const onSaid = vi.fn();
    await act(async () => root.render(<RunScreen run={run({})} feed={{ runId: 'r', items, plan: [], loaded: true }} needs={[]} live line="live" heardAt={null} held={[]} onHold={() => {}} onDiscard={() => {}} onRetry={() => {}} onBack={() => {}} onGone={() => {}} onNeed={() => {}} onSaid={onSaid} onGo={onGo} />));
    await type(composer(), '/review stacked --base feature');
    await send();
    expect(bodies).toEqual([expect.objectContaining({ projectId: 'a'.repeat(16), source: { kind: 'branch', branch: 'stacked', base: 'feature' } })]);
  });

  it('starts a review from /review and /code-review without sending them as words', async () => {
    const onSaid = vi.fn();
    await act(async () => root.render(<RunScreen run={run({})} feed={{ runId: 'r', items, plan: [], loaded: true }} needs={[]} live line="live" heardAt={null} held={[]} onHold={() => {}} onDiscard={() => {}} onRetry={() => {}} onBack={() => {}} onGone={() => {}} onNeed={() => {}} onSaid={onSaid} onGo={onGo} />));
    await type(composer(), '/review');
    await send();
    await type(composer(), '/code-review #7');
    await send();
    await type(composer(), '/security-review');
    await send();
    expect(bodies).toEqual([
      expect.objectContaining({ projectId: 'a'.repeat(16), source: { kind: 'uncommitted' } }),
      expect.objectContaining({ projectId: 'a'.repeat(16), source: { kind: 'pull_request', number: 7 } }),
      expect.objectContaining({ projectId: 'a'.repeat(16), source: { kind: 'uncommitted' }, focus: 'security' }),
    ]);
    expect(onSaid).toHaveBeenCalledWith({ ok: true, said: 'The review is running.' });
    await act(async () => undefined);
    expect(document.body.textContent).toContain('Off by one');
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

  it('renders a queued message as markdown', async () => {
    await show({ live: true, state: 'working', queued: [{ id: 'q1', text: 'use **blue**' }] });
    expect(host.querySelector('strong')?.textContent).toBe('blue');
    expect(host.textContent).not.toContain('**blue**');
  });

  it('renders a person’s message as markdown, the same way the desktop chat does', async () => {
    items[0] = { id: 'i1', at: 1, kind: 'you', text: 'Fix **the login**' };
    await show();
    expect(host.querySelector('strong')?.textContent).toBe('the login');
    expect(host.textContent).not.toContain('**the login**');
    items[0] = { id: 'i1', at: 1, kind: 'you', text: 'Fix the login' };
  });

  it('says the model is taking a while after 45 seconds with no new words', async () => {
    vi.useFakeTimers();
    try {
      await show({ live: true, state: 'working' });
      expect(host.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(host.textContent).toContain('The model is taking a while');
    } finally {
      vi.useRealTimers();
    }
  });
});
