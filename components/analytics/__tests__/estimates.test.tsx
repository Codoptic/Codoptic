import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportReport, UsageDay, UsageReport } from '@/lib/analytics/types';
import { TodayTokens } from '@/components/code-space/TodayTokens';
import { AgentRow } from '../AgentRow';
import { AnalyticsTable } from '../AnalyticsTable';
import { Answers } from '../Answers';
import { DayBreakdown } from '../DayBreakdown';
import { Limits } from '../Limits';
import { OtherAgents, type SourcesView } from '../OtherAgents';
import { basicSentence } from '../themes/basic';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Every figure that holds an estimate says so, and only those: each is judged by its own range. */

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
  if (root) act(() => root?.unmount());
  container?.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}
const flush = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const day = (index: number, tokens: number, estimated = 0): UsageDay => ({
  day: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
  tokens, inputTokens: tokens, outputTokens: 0, cachedTokens: 0, usd: 0, replies: tokens ? 1 : 0, toolCalls: 0, runs: 0,
  byKind: {}, byModel: {}, byAgent: {}, ...(estimated ? { estimatedTokens: estimated } : {}),
});

/** 40 days; only the one `ago` days back holds an estimate. */
function report(ago: number, estimated = 50): UsageReport {
  const days = Array.from({ length: 40 }, (_, i) => day(i, 100, i === 39 - ago ? estimated : 0));
  return {
    filter: { days: 40 }, days,
    totals: { tokens: 4000, inputTokens: 4000, outputTokens: 0, cachedTokens: 0, usd: 0, replies: 40, toolCalls: 0, runs: 0, activeDays: 40, estimatedShare: estimated / 4000, estimatedTokens: estimated },
    models: [], tools: [], projects: [],
    agents: [{ agent: 'cursor', tokens: 1000, estimatedTokens: estimated }, { agent: 'codoptic', tokens: 3000 }],
    streak: { current: 40, longest: 40 },
    choices: { models: [], agents: [], projects: [] },
  };
}

const card = (el: HTMLElement, label: string) => [...el.querySelectorAll('.grid > div')].find((node) => node.querySelector('p')?.textContent === label)!.textContent!;

describe('headline cards', () => {
  it('marks only the cards whose own range holds an estimate', () => {
    const el = mount(<Answers report={report(20)} />);
    expect(card(el, 'Today')).not.toMatch(/estimated/i);
    expect(card(el, 'This week')).not.toMatch(/estimated/i);
    expect(card(el, 'Last 30 days')).toMatch(/partly estimated/i);
    expect(card(el, 'Last 12 months')).toMatch(/partly estimated/i);
  });

  it('says estimated when the whole figure is', () => {
    const el = mount(<Answers report={report(0, 100)} />);
    expect(card(el, 'Today')).toMatch(/Estimated from text/);
  });
});

describe('who used what', () => {
  it('marks the agent whose tokens hold an estimate', () => {
    const el = mount(<AgentRow report={report(0)} value="" dark onChange={() => {}} />);
    const [cursor, codoptic] = [...el.querySelectorAll('button')].sort((a) => (a.textContent!.includes('Cursor') ? -1 : 1));
    expect(cursor!.textContent).toContain('partly estimated');
    expect(cursor!.getAttribute('aria-label')).toContain('partly estimated');
    expect(codoptic!.textContent).not.toContain('estimated');
  });
});

describe('the day, the table and the limits', () => {
  it('mark the figures that hold an estimate', () => {
    const data = report(0);
    expect(mount(<DayBreakdown report={data} day={data.days.at(-1)} />).textContent).toContain('partly estimated');
    expect(mount(<DayBreakdown report={data} day={data.days[0]} />).textContent).not.toContain('estimated');
    const rows = [...mount(<AnalyticsTable report={data} />).querySelectorAll('tbody tr')];
    expect(rows[0]!.textContent).toContain('est.');
    expect(rows[1]!.textContent).not.toContain('est.');
    expect(container!.querySelector('tfoot')!.textContent).toContain('est.');
    const use = { of: 'm', about: 'model' as const, span: 'day' as const, used: 10, limit: 100, resetsAt: 1000 };
    const settings = { on: true, standard: {}, models: {}, agents: {} };
    expect(mount(<Limits settings={settings} now={0} uses={[{ ...use, estimated: 4 }]} />).textContent).toContain('partly estimated');
    expect(mount(<Limits settings={settings} now={0} uses={[use]} />).textContent).not.toContain('estimated');
  });
});

describe("today's line", () => {
  it.each([
    [{ tokens: 500, estimatedTokens: 5 }, 'tokens (partly estimated)'],
    [{ tokens: 500, estimatedTokens: 500 }, 'tokens (estimated)'],
    [{ tokens: 500 }, null],
  ])('marks %o', async (totals, words) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ totals }))));
    const el = mount(<TodayTokens />);
    await flush();
    await flush();
    expect(el.textContent).toContain('Today: ');
    if (words) expect(el.textContent).toContain(words);
    else expect(el.textContent).not.toContain('estimated');
  });
});

describe('all agents together', () => {
  const imports = (measure: 'tokens' | 'estimate', ledgerEstimated: number): ImportReport => ({
    generatedAt: 0, range: { days: 30, from: '2026-11-29', to: '2026-12-28' }, sources: [],
    agents: [{ agent: 'cursor', name: 'Cursor', measure, tokens: 100, input: 100, output: 0, cacheRead: 0, cacheWrite: 0, replies: 1, sessions: 1, activeDays: 1, models: [], projects: [] }],
    days: [], totals: { tokens: 100, sessions: 1, replies: 1, activeDays: 1 },
    ledger: { tokens: 300, agents: [], ...(ledgerEstimated ? { estimatedTokens: ledgerEstimated } : {}) },
    combined: { tokens: 400, overlapNote: 'Note.' },
  });
  const lines = async (data: ImportReport) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sources: [], busy: false, home: '~', report: data } satisfies SourcesView))));
    const el = mount(<OtherAgents endpoint="/x" days={30} writable />);
    await flush();
    await flush();
    const line = (start: string) => [...el.querySelectorAll('p')].find((p) => p.textContent!.startsWith(start))!.textContent!;
    return { own: line('Codoptic'), all: line('All agents together') };
  };

  it('is marked when an imported agent is estimated', async () => {
    const { own, all } = await lines(imports('estimate', 0));
    expect(all).toContain('partly estimated');
    expect(own).not.toContain('estimated');
  });

  it('is marked when only Codoptic has estimates, and not when nothing does', async () => {
    const mixed = await lines(imports('tokens', 20));
    expect(mixed.all).toContain('partly estimated');
    expect(mixed.own).toContain('partly estimated');
    const exact = await lines(imports('tokens', 0));
    expect(exact.all).not.toContain('estimated');
  });
});

describe('the sentence on the basic picture', () => {
  it('says when the total holds an estimate', () => {
    expect(basicSentence(report(0))).toContain('tokens (partly estimated) in 40 days');
    expect(basicSentence(report(0, 0))).not.toContain('estimated');
  });
});
