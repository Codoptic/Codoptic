import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { ResearchSummary } from '@/lib/research/types';
import { ResearchList } from '../ResearchList';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function summary(overrides: Partial<ResearchSummary> = {}): ResearchSummary {
  return {
    id: 'aaaaaaaaaaaa',
    question: 'Which queue?',
    title: 'Queues for a small team',
    status: 'running',
    stage: 'researching',
    createdAt: 1,
    updatedAt: 1,
    sourceCount: 2,
    claimCount: 0,
    ...overrides,
  };
}

function render(reports: ResearchSummary[]): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<ResearchList reports={reports} />));
  return container;
}

describe('the desktop research list', () => {
  it('shows a running report’s stage', () => {
    const el = render([summary()]);
    expect(el.textContent).toContain('Reading sources');
    expect(el.textContent).not.toContain('Running');
  });

  it('still says Check the plan when the plan waits', () => {
    const el = render([summary({ stage: 'plan_ready' })]);
    expect(el.textContent).toContain('Check the plan');
  });

  it('renders a report title as markdown', () => {
    const el = render([summary({ title: 'How **latency** changed' })]);
    expect(el.querySelector('strong')?.textContent).toBe('latency');
    expect(el.textContent).not.toContain('**latency**');
  });
});
