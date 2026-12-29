import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewSheet } from '../ReviewSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const finding = (over: Record<string, unknown>) => ({ title: 'Off by one', problem: 'Drops the last row.', severity: 'high', file: 'rows.ts', line: 12, ruling: 'real', ...over });
const done = {
  id: 'rev-1', projectName: 'Codoptic', title: 'Uncommitted changes', state: 'done', stage: 'Finished', files: ['rows.ts'], notReviewed: [],
  reviewers: { asked: 3, answered: 3 }, indexes: undefined,
  findings: [finding({}), finding({ line: 40, severity: 'low', unticked: true, title: 'Name could be clearer' }), finding({ line: 70, fixStatus: 'not_fixed', fixReason: 'The caller is outside this repo.' })],
};

describe('the phone review sheet offers Fix', () => {
  let root: Root;
  let host: HTMLDivElement;
  let calls: Array<{ url: string; body?: string }>;
  beforeEach(() => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined });
      return new Response(JSON.stringify({ review: done, ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it('counts the ticked findings, and sends the fix', async () => {
    await act(async () => { root.render(<ReviewSheet id="rev-1" onClose={() => {}} />); });
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).toContain('Fix 1 finding');
    expect(document.body.textContent).toContain('Not fixed');
    expect(document.body.textContent).toContain('The caller is outside this repo.');
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.checked).toBe(true);
    expect(boxes[1]!.checked).toBe(false);
    const fix = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Fix 1 finding'))!;
    await act(async () => { fix.click(); await Promise.resolve(); });
    expect(calls.some((c) => c.url.endsWith('/api/phone/reviews/rev-1') && c.body === '{"fix":true}')).toBe(true);
  });
});
