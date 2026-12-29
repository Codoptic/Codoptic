import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsageDay, UsageReport } from '@/lib/analytics/types';
import { budgetText } from '@/lib/alerts/service';
import { DailyBars, ModelLines } from '../AnalyticsCharts';
import { AnalyticsStage, axisLine } from '../AnalyticsStage';
import { summaryLine } from '../grid';
import { HeatGrid } from '../HeatGrid';
import { buildSampleReport } from '../sample';
import { THEMES, themeById } from '../themes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The pictures say which of their figures were counted from text, as the cards and the table do. */

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let drawn: string[] = [];

/** A 2D context that keeps what was written and ignores every other call. */
function fakeContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop() {} };
  const known: Record<string, unknown> = {
    fillText: (text: string) => drawn.push(String(text)),
    measureText: (text: string) => ({ width: String(text).length * 7 }),
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    createConicGradient: () => gradient,
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  return new Proxy(known, {
    get: (target, key: string) => (key in target ? target[key] : () => undefined),
    set: (target, key: string, value) => ((target[key] = value), true),
  }) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  drawn = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('Path2D', class { moveTo() {} lineTo() {} closePath() {} arc() {} rect() {} roundRect() {} quadraticCurveTo() {} bezierCurveTo() {} ellipse() {} addPath() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fakeContext()) as never);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 900, bottom: 420, width: 900, height: 420, toJSON: () => ({}) });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

/** A sample year in which every day is partly estimated, or none is. */
function sample(estimated: boolean): UsageReport {
  const report = buildSampleReport({ days: 90 });
  const days: UsageDay[] = report.days.map((d) => (estimated && d.tokens > 0 ? { ...d, estimatedTokens: 1 } : d));
  const counted = days.reduce((sum, d) => sum + (d.estimatedTokens ?? 0), 0);
  return { ...report, days, totals: { ...report.totals, estimatedShare: counted / report.totals.tokens, ...(counted ? { estimatedTokens: counted } : {}) } };
}
const lastUsed = (report: UsageReport) => report.days.reduce((found, d, i) => (d.tokens > 0 ? i : found), 0);
/** A written total: a figure followed by "tokens". Axis ticks and shares are not totals. */
const TOTAL = /\d(\.\d)?[kMB]? tokens/;

describe('picture styles', () => {
  for (const theme of THEMES) {
    for (const estimated of [true, false]) {
      it(`${theme.name} ${estimated ? 'marks every token total it writes' : 'writes no mark when nothing is estimated'}`, () => {
        const report = sample(estimated);
        const Stage = theme.Stage;
        const el = mount(<Stage report={report} dark={false} phone={false} reduced picked={lastUsed(report)} onPick={() => {}} replayToken={0} />);
        const words = [...drawn, ...[...el.querySelectorAll('svg text')].map((node) => node.textContent ?? '')];
        const totals = words.filter((text) => TOTAL.test(text) || /^Average /.test(text));
        if (theme.id !== 'terrain') expect(totals.length).toBeGreaterThan(0);
        for (const text of totals) {
          if (estimated) expect(text).toMatch(/est\.|estimated/);
          else expect(text).not.toMatch(/est\.|estimated/);
        }
      });
    }
  }
});

describe('the words around the picture', () => {
  it('marks the busiest day and the picked day', () => {
    const report = sample(true);
    expect(axisLine(report)).toContain('tokens (est.)');
    expect(axisLine(sample(false))).not.toContain('est.');
    const el = mount(<AnalyticsStage report={report} theme={themeById('snake')} dark={false} phone={false} reduced rangeWord="the last 90 days" />);
    act(() => {
      el.querySelector('canvas')!.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    const picked = el.querySelector('[role="status"]')!.textContent!;
    if (report.days.at(-1)!.tokens > 0) expect(picked).toContain('tokens (est.)');
  });

  it('never rounds a small estimated share down to nothing', () => {
    const report = sample(true);
    expect(summaryLine(report, 'the last 90 days')).toContain('Less than 1% is estimated');
    expect(summaryLine(report, 'the last 90 days')).not.toContain('About 0%');
  });

  it('says so under the daily bars and the lines by model', () => {
    for (const chart of [
      (report: UsageReport) => <DailyBars report={report} by="model" dark={false} chart={themeById('basic').chart} />,
      (report: UsageReport) => <ModelLines report={report} dark={false} chart={themeById('basic').chart} />,
    ]) {
      expect(mount(chart(sample(true))).querySelector('figcaption')!.textContent).toContain('Includes estimates from text');
      expect(mount(chart(sample(false))).querySelector('figcaption')!.textContent).not.toContain('estimate');
    }
  });
});

describe('the calendar', () => {
  it('labels its total and each day that holds an estimate, and no other', () => {
    const base = sample(false);
    const at = lastUsed(base);
    const days = base.days.map((d, i) => (i === at ? { ...d, estimatedTokens: d.tokens } : d));
    const el = mount(<HeatGrid days={days} selected={null} onSelect={() => {}} />);
    expect(el.querySelector('p')!.textContent).toContain('partly estimated');
    const names = [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')!);
    expect(names[at]).toMatch(/tokens, estimated$/);
    expect(names.filter((name) => name.includes('estimated'))).toHaveLength(1);
    expect(el.querySelector('[aria-live="polite"]')!.textContent).toContain('tokens, estimated');
  });
});

describe('budget alerts', () => {
  const use = { level: 80 as const, label: 'cursor', span: 'day' as const, used: 800_000, limit: 1_000_000, resetsAt: 0 };

  it('says when the used figure holds an estimate', () => {
    expect(budgetText({ ...use, estimated: 800_000 })).toContain('(estimated)');
    expect(budgetText({ ...use, estimated: 10 })).toContain('(partly estimated)');
    expect(budgetText(use)).not.toContain('estimated');
  });
});
