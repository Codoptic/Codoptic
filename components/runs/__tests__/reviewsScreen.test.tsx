import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewItem, ReviewsPanel } from '../Reviews';
import type { BoardReview } from '../runsApi';

const calls = vi.hoisted(() => ({
  setReviewTicked: vi.fn(async (_id: string, _index: number, _ticked: boolean) => ({ ok: true as const, value: {} })),
  startReviewFix: vi.fn(async (_id: string) => ({ ok: true as const, value: { runId: 'run-1' } })),
  stopReview: vi.fn(async (_id: string) => ({ ok: true as const, value: {} })),
  resumeAudit: vi.fn(async (_id: string, _model: unknown) => ({ ok: true as const, value: { id: 'x' } })),
  dismissAuditFinding: vi.fn(async (_id: string, _index: number, _reason: string) => ({ ok: true as const, value: {} })),
  startAudit: vi.fn(async (_body: unknown) => ({ ok: true as const, value: { id: 'a1' } })),
  restoreAuditFinding: vi.fn(async (_id: string, _index: number) => ({ ok: true as const, value: {} })),
  deleteReview: vi.fn(async (_id: string) => ({ ok: true as const, value: {} })),
}));
vi.mock('../runsApi', async (importOriginal) => ({ ...(await importOriginal<typeof import('../runsApi')>()), ...calls }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const finding = (over: Record<string, unknown> = {}) => ({ title: 'Off by one', problem: 'The last row is dropped.', severity: 'high', file: 'rows.ts', line: 12, ruling: 'real', ...over });
const base = (patch: Partial<BoardReview> = {}): BoardReview => ({
  id: 'rev-1', projectName: 'app', title: 'Uncommitted changes', state: 'done', stage: 'Finished', createdAt: 1, files: ['rows.ts'], notReviewed: [],
  reviewers: { asked: 3, answered: 3 }, findings: [finding(), finding({ line: 40, severity: 'low', unticked: true, title: 'Name could be clearer' })], ...patch,
} as BoardReview);

/** Runs the calls the way the page does: the outcome is awaited and its failure is shown, so a test sees the call itself. */
const act1 = vi.fn(async (_key: string, action: () => Promise<unknown>) => { await action(); });

describe('the Reviews screen: a review', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    Object.values(calls).forEach((fn) => fn.mockClear());
    act1.mockClear();
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  const render = (review: BoardReview) => act(() => { root.render(<ul><ReviewItem review={review} busy={null} act={act1 as never} /></ul>); });

  it('ticks a finding, and unticks one that is a nit by default', async () => {
    render(base());
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
    await act(async () => { boxes[1]!.click(); });
    expect(calls.setReviewTicked).toHaveBeenCalledWith('rev-1', 1, true);
  });

  it('says how many findings Fix will fix, and starts the fix', async () => {
    render(base());
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Fix 1 finding')!;
    expect(button).toBeTruthy();
    await act(async () => { button.click(); });
    expect(calls.startReviewFix).toHaveBeenCalledWith('rev-1');
  });

  it('shows each outcome of the fix with its reason', () => {
    render(base({
      fix: { state: 'done', indexes: [0, 1] }, sessionId: undefined,
      findings: [finding({ fixStatus: 'fixed' }), finding({ line: 40, fixStatus: 'not_fixed', fixReason: 'The caller is outside this repo.', unticked: true }), finding({ line: 50, fixStatus: 'already_fine', unticked: true })],
    } as never));
    const text = document.body.textContent ?? '';
    expect(text).toContain('Fixed');
    expect(text).toContain('Not fixed');
    expect(text).toContain('The caller is outside this repo.');
    expect(text).toContain('Already fine');
  });

  it('links to the run the fix opened', () => {
    render(base({ fix: { state: 'working', indexes: [0], runId: 'run-9', sessionId: 'mcp-1-abc' } } as never));
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent?.includes('Open the run'));
    expect(link?.getAttribute('href')).toBe('/code?session=mcp-1-abc');
  });

  it('stops a review that is working', async () => {
    render(base({ state: 'working', stage: 'Reading the change' }));
    const stop = document.querySelector<HTMLButtonElement>('[aria-label="Stop review"]');
    expect(stop).toBeTruthy();
    await act(async () => { stop!.click(); });
    expect(calls.stopReview).toHaveBeenCalledWith('rev-1');
  });
});

describe('the Reviews screen: an audit report', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    Object.values(calls).forEach((fn) => fn.mockClear());
    act1.mockClear();
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  const audit = {
    scope: [], parts: [{ id: 'secrets', name: 'Secrets in code', state: 'done' as const, files: 1 }, { id: 'exec', name: 'Shell and file access', state: 'failed' as const, files: 2, note: 'timed out' }],
    notLookedAt: ['Dependency versions were not checked against a vulnerability database.'], gone: [{ key: 'k2', title: 'Old check removed', file: 'old.ts', severity: 'low' as const }],
  };
  const render = (review: BoardReview) => act(() => { root.render(<ul><ReviewItem review={review} busy={null} act={act1 as never} /></ul>); });

  it('shows the parts, what was not looked at, and what is gone', () => {
    render(base({ audit, findings: [finding({ part: 'secrets', key: 'k1', evidence: 'Value hidden: src/config.ts:1', change: 'new', title: 'Key in code' })] } as never));
    const text = document.body.textContent ?? '';
    expect(text).toContain('Secrets in code: checked');
    expect(text).toContain('Shell and file access: did not finish');
    expect(text).toContain('Not looked at');
    expect(text).toContain('vulnerability database');
    expect(text).toContain('Gone since the last audit');
    expect(text).toContain('Value hidden: src/config.ts:1');
    expect(text).toContain('New');
  });

  it('dismisses a finding with a reason', async () => {
    render(base({ audit, findings: [finding({ part: 'secrets', key: 'k1', title: 'Key in code' })] } as never));
    const open = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss')!;
    await act(async () => { open.click(); });
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Why it is not a problem"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Only a test key.');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss' && b.type === 'submit')!;
    await act(async () => { submit.click(); });
    expect(calls.dismissAuditFinding).toHaveBeenCalledWith('rev-1', 0, 'Only a test key.');
  });

  it('carries a stopped audit on', async () => {
    render(base({ audit, state: 'stopped', stage: 'Stopped' } as never));
    const carry = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Carry on')!;
    await act(async () => { carry.click(); });
    expect(calls.resumeAudit).toHaveBeenCalledWith('rev-1', expect.objectContaining({ providerId: expect.any(String) }));
  });
});

describe('the Reviews screen: the audit form', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('offers a model picker, defaulted to the current choice', async () => {
    const project = { id: 'p1', name: 'app', rootPath: '/work/app' };
    await act(async () => { root.render(<ReviewsPanel reviews={[]} loading={false} projects={[project]} busy={null} act={act1 as never} onStarted={() => undefined} />); });
    const open = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Security audit')!;
    await act(async () => { open.click(); });
    const model = document.querySelector<HTMLInputElement>('form[aria-label="Security audit"] input[list]');
    expect(model).toBeTruthy();
    expect(model!.value).not.toBe('');
  });
});

describe('the Reviews screen: dismissals, ruled out and delete', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    Object.values(calls).forEach((fn) => fn.mockClear());
    act1.mockClear();
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const render = (review: BoardReview) => act(() => { root.render(<ul><ReviewItem review={review} busy={null} act={act1 as never} /></ul>); });
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;

  it('says how many findings are hidden by dismissals, and restores one', async () => {
    render(base({ audit: { scope: [], parts: [], notLookedAt: [], gone: [] }, findings: [finding({ key: 'k1', dismissed: { reason: 'Public endpoint.', at: 1 } }), finding({ line: 70, title: 'Other' })] } as never));
    expect(document.body.textContent).toContain('1 hidden by dismissals');
    expect(document.body.textContent).not.toContain('Public endpoint.');
    await act(async () => { button('Show 1 hidden by dismissals').click(); });
    expect(document.body.textContent).toContain('Public endpoint.');
    await act(async () => { button('Restore').click(); });
    expect(calls.restoreAuditFinding).toHaveBeenCalledWith('rev-1', 0);
  });

  it('keeps a ruled-out finding under Ruled out, with the checker reason', async () => {
    render(base({ findings: [finding({ ruling: 'dismissed', reason: 'The comment says it is validated; it is not.' })] } as never));
    await act(async () => { button('Show 1 raised and ruled out').click(); });
    expect(document.body.textContent).toContain('The comment says it is validated; it is not.');
  });

  it('deletes a finished review only after a second press', async () => {
    render(base());
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Delete"]')!.click(); });
    expect(calls.deleteReview).not.toHaveBeenCalled();
    await act(async () => { button('Delete for good').click(); });
    expect(calls.deleteReview).toHaveBeenCalledWith('rev-1');
  });

  it('does not offer delete while a review is still going', () => {
    render(base({ state: 'working', stage: 'Reading the change' }));
    expect(document.querySelector('[aria-label="Delete"]')).toBeNull();
  });
});


describe('the Reviews screen: a finished review counts as read only when it is opened', () => {
  let root: Root;
  let host: HTMLDivElement;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  const recordUrl = '/api/code-space/reviews/rev-1';
  const opened = () => fetchSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes(recordUrl));
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    window.history.replaceState(null, '', '/runs');
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    fetchSpy.mockRestore();
    window.history.replaceState(null, '', '/runs');
  });
  const render = (review: BoardReview) => act(() => { root.render(<ul><ReviewItem review={review} busy={null} act={act1 as never} /></ul>); });

  it('does not open a finished review just by listing it', () => {
    render(base());
    expect(opened()).toBe(false);
  });

  it('opens a finished review when the person goes into it', () => {
    render(base());
    act(() => { host.querySelector('li')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
    expect(opened()).toBe(true);
  });

  it('opens a finished review when it is reached from Needs you', () => {
    window.history.replaceState(null, '', '/runs#reviews/rev-1');
    render(base());
    expect(opened()).toBe(true);
  });

  it('does not count a review that is still running as read', () => {
    render(base({ state: 'working' }));
    act(() => { host.querySelector('li')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); });
    expect(opened()).toBe(false);
  });
});
