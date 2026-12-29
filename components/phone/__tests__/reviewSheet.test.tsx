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
});
