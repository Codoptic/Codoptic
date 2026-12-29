import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewItem } from '../Reviews';
import type { BoardReview } from '../runsApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const review = (patch: Partial<BoardReview> = {}): BoardReview => ({
  id: 'rev-1',
  projectName: 'Codoptic',
  title: 'Uncommitted changes',
  state: 'working',
  stage: 'Reading the change',
  createdAt: Date.now(),
  files: ['src.ts'],
  notReviewed: [],
  reviewers: { asked: 4, answered: 0 },
  findings: [],
  ...patch,
});

describe('a working review', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('says the model is taking a while after 45 seconds with no new stage or answer', async () => {
    vi.useFakeTimers();
    try {
      act(() => root.render(<ul><ReviewItem review={review()} busy={null} act={async () => {}} /></ul>));
      expect(host.textContent).toContain('Reading the change');
      expect(host.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(host.textContent).toContain('The model is taking a while');
      expect(host.querySelector('[aria-label="Stop review"]')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders a finding as markdown', () => {
    act(() => root.render(<ul><ReviewItem review={review({
      state: 'done',
      stage: 'Finished',
      findings: [{ title: 'Missing **login** check', problem: 'The **login** check is missing.', severity: 'high', file: 'src.ts', line: 4, suggestion: 'Add `requireUser`.', ruling: 'real', reason: 'The path skips **auth**.' }],
    })} busy={null} act={async () => {}} /></ul>));
    expect(host.querySelectorAll('strong')).toHaveLength(3);
    expect([...host.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['login', 'login', 'auth']);
    expect(host.textContent).not.toContain('**login** check');
    expect(host.querySelector('code')?.textContent).toBe('requireUser');
    expect(host.textContent).not.toContain('**login**');
  });
});
