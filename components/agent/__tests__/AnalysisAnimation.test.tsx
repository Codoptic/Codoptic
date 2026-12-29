import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDiagramStore } from '@/lib/state/store';
import { AnalysisAnimation } from '../AnalysisAnimation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('a running analysis', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    useDiagramStore.setState({
      agentStage: 'plan',
      agentLog: [{ ts: Date.now(), stage: 'plan', message: 'Designing the diagram', level: 'info' }],
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('says the model is taking a while after 45 seconds with no new stage or log', async () => {
    vi.useFakeTimers();
    try {
      act(() => root.render(<AnalysisAnimation title="Generating questions…" onCancel={() => undefined} />));
      expect(document.body.textContent).toContain('Generating questions');
      expect(document.body.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(document.body.textContent).toContain('The model is taking a while');
      expect(Array.from(document.body.querySelectorAll('button')).some((button) => button.textContent?.trim() === 'Stop')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
