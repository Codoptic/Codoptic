import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewSheet } from '../ReviewSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const working = {
  id: 'rev-1',
  projectName: 'Codoptic',
  title: 'Uncommitted changes',
  state: 'working' as const,
  stage: 'Reading the change',
  files: ['src.ts'],
  notReviewed: [],
  reviewers: { asked: 4, answered: 0 },
  findings: [],
};

describe('a phone review', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ review: working }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it('says the model is taking a while after 45 seconds with no new stage or answer', async () => {
    vi.useFakeTimers();
    try {
      act(() => root.render(<ReviewSheet id="rev-1" onClose={() => {}} />));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(document.body.textContent).toContain('Reading the change');
      expect(document.body.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(document.body.textContent).toContain('The model is taking a while');
      expect(document.querySelector('[aria-label="Stop review"]')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders a finding as markdown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      review: {
        ...working,
        state: 'done',
        stage: 'Finished',
        findings: [{ title: 'Missing **login** check', problem: 'The **login** check is missing.', severity: 'high', file: 'src.ts', line: 4, suggestion: 'Add `requireUser`.', ruling: 'real', reason: 'The path skips **auth**.' }],
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    act(() => root.render(<ReviewSheet id="rev-1" onClose={() => {}} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect([...document.body.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['login', 'login', 'auth']);
    expect(document.body.textContent).not.toContain('**login** check');
    expect(document.body.querySelector('code')?.textContent).toBe('requireUser');
    expect(document.body.textContent).not.toContain('**login**');
  });

  /** A fake Mac: GET reads the review, every POST is recorded and answered by `answer`. */
  function fakeMac(review: object, answer: () => Promise<Response> = async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })) {
    const posts: Array<Record<string, unknown>> = [];
    const mock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return answer();
      }
      return new Response(JSON.stringify({ review }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', mock);
    return posts;
  }
  const button = (text: string) => [...document.body.querySelectorAll('button')].find((node) => node.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

  it('asks for a second tap before deleting the review', async () => {
    const posts = fakeMac({ ...working, state: 'done', stage: 'Finished', findings: [] });
    act(() => root.render(<ReviewSheet id="rev-1" onClose={() => {}} />));
    await flush();
    act(() => button('Delete this review')?.click());
    await flush();
    expect(posts).toEqual([]);
    expect(button('Delete this review')).toBeUndefined();
    act(() => button('Delete for good')?.click());
    await flush();
    expect(posts).toEqual([{ delete: true }]);
  });

  it('sends one fix request when Fix is tapped twice', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const posts = fakeMac({
      ...working,
      state: 'done',
      stage: 'Finished',
      audit: { scope: [], parts: [], notLookedAt: [], gone: [] },
      findings: [{ title: 'Missing check', problem: 'No check.', severity: 'high', file: 'src.ts', line: 4, ruling: 'real' }],
    }, async () => { await gate; return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }); });
    act(() => root.render(<ReviewSheet id="rev-1" onClose={() => {}} />));
    await flush();
    act(() => (document.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    await flush();
    const fix = button('Fix 1 finding');
    expect(fix).toBeTruthy();
    act(() => { fix?.click(); fix?.click(); });
    await flush();
    release();
    await flush();
    expect(posts.filter((body) => body.fix === true)).toHaveLength(1);
  });

  it('sends one resume request when Carry on is tapped twice', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const posts = fakeMac({ ...working, state: 'stopped', stage: 'Stopped', audit: { scope: [], parts: [], notLookedAt: [], gone: [] } }, async () => { await gate; return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }); });
    act(() => root.render(<ReviewSheet id="rev-1" onClose={() => {}} />));
    await flush();
    const carry = button('Carry on');
    act(() => { carry?.click(); carry?.click(); });
    await flush();
    release();
    await flush();
    expect(posts.filter((body) => body.resume === true)).toHaveLength(1);
  });
});
