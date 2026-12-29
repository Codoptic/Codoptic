import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComparisonItem } from '../Comparisons';
import type { BoardComparison } from '../runsApi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const comparison = (patch: Partial<BoardComparison> = {}): BoardComparison => ({
  id: 'cmp-1',
  projectName: 'Codoptic',
  task: 'Fix the login check',
  createdAt: Date.now(),
  tries: [
    { index: 0, providerId: 'openai', model: 'test-a', state: 'working', files: [], verified: false },
    { index: 1, providerId: 'openai', model: 'test-b', state: 'queued', files: [], verified: false },
  ],
  ...patch,
});

describe('a working comparison', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('renders a finished copy’s summary as markdown', () => {
    act(() => root.render(<ul><ComparisonItem comparison={comparison({
      tries: [{ index: 0, providerId: 'openai', model: 'test-a', state: 'done', files: [], verified: true, summary: 'Patched **the login check**.' }],
    })} busy={null} act={async () => {}} /></ul>));
    expect(host.querySelector('strong')?.textContent).toBe('the login check');
    expect(host.textContent).not.toContain('**the login check**');
  });

  it('says the model is taking a while after 45 seconds with no new copy progress', async () => {
    vi.useFakeTimers();
    try {
      act(() => root.render(<ul><ComparisonItem comparison={comparison()} busy={null} act={async () => {}} /></ul>));
      expect(host.textContent).toContain('Working');
      expect(host.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(host.textContent).toContain('The model is taking a while');
      expect(host.querySelector('[aria-label="Stop all copies"]')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
