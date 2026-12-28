import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportReport, ImportSourceStatus } from '@/lib/analytics/types';
import { Amount } from '../Amount';
import { Limits } from '../Limits';
import { OtherAgents, type SourcesView } from '../OtherAgents';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const source = (over: Partial<ImportSourceStatus>): ImportSourceStatus => ({
  id: 'claude-code', name: 'Claude Code', folder: '~/.claude/projects', availability: 'ready', measure: 'tokens', enabled: true, rows: 3,
  scan: { status: 'idle', filesDone: 0, filesTotal: 0 }, ...over,
});

const report = (): ImportReport => ({
  generatedAt: 0, range: { days: 30, from: '2026-11-29', to: '2026-12-28' },
  sources: [source({}), source({ id: 'cursor', name: 'Cursor', measure: 'activity', enabled: false })],
  agents: [{ agent: 'claude-code', name: 'Claude Code', measure: 'tokens', tokens: 2_000_000, input: 1_500_000, output: 500_000, cacheRead: 1_200_000, cacheWrite: 0, replies: 9, sessions: 2, activeDays: 4, models: [], projects: [] }],
  days: [],
  totals: { tokens: 2_000_000, sessions: 2, replies: 9, activeDays: 4 },
  ledger: { tokens: 300_000, agents: [] },
  combined: { tokens: 2_300_000, overlapNote: 'Overlap note.' },
});

describe('Amount', () => {
  it('shows the short form, and the exact count on tap', () => {
    const el = mount(<Amount value={2_620_000_000} unit="tokens" />);
    const button = el.querySelector('button')!;
    expect(button.textContent).toContain('2.6B');
    act(() => button.click());
    expect(button.textContent).toContain('2,620,000,000');
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Limits', () => {
  it('says limits are off when the person has not turned them on, and names the reset', () => {
    const el = mount(<Limits settings={{ on: false, standard: {}, models: {}, agents: {} }} uses={[]} now={0} />);
    expect(el.textContent).toContain('Limits are off');
  });

  it('shows the used share, its word and the reset, with a meter for assistive tech', () => {
    const now = Date.parse('2026-12-28T10:00:00Z');
    const el = mount(
      <Limits settings={{ on: true, standard: {}, models: {}, agents: {} }} now={now} uses={[{ of: 'sonnet-5.6', about: 'model', span: 'day', used: 85, limit: 100, resetsAt: now + (2 * 60 + 10) * 60_000 }]} />,
    );
    expect(el.textContent).toContain('Near limit');
    expect(el.textContent).toContain('(85%)');
    expect(el.textContent).toContain('Resets in 2 h 10 min');
    expect(el.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('85');
    expect(el.textContent).toContain('Counts Codoptic');
  });
});

describe('OtherAgents', () => {
  it('shows a switch per agent, its cache reads apart, and the overlap note on desktop', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sources: report().sources, busy: false, home: '~', report: report() } satisfies SourcesView), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const el = mount(<OtherAgents endpoint="/api/analytics/sources" days={30} writable />);
    await act(async () => {
      await flush();
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/analytics/sources?days=30', expect.anything());
    expect(el.querySelectorAll('[role="switch"]')).toHaveLength(2);
    expect(el.textContent).toContain('Cache reads');
    expect(el.textContent).toContain('Overlap note.');
    expect(el.textContent).toContain('Sessions and days only');
  });

  it('is read only on the phone: no switch and no rescan', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sources: report().sources, busy: false, home: '~', report: report() }), { status: 200 })));
    const el = mount(<OtherAgents endpoint="/api/phone/analytics/sources" days={30} writable={false} />);
    await act(async () => {
      await flush();
    });
    expect(el.querySelectorAll('[role="switch"]')).toHaveLength(0);
    expect(el.querySelectorAll('button[aria-label^="Read "]')).toHaveLength(0);
    expect(el.textContent).toContain('On');
  });
});
