import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeatGrid } from '../HeatGrid';
import { heatCuts, heatLevel } from '../heat';
import { buildSampleReport } from '../sample';
import { formatInt } from '../grid';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

const cellsOf = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLButtonElement>('[role="group"] button'));
const key = (el: HTMLElement, k: string) => act(() => {
  cellsOf(el).find((c) => c.tabIndex === 0)!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
});
const readout = (el: HTMLElement) => el.querySelector('[aria-live="polite"]')!.textContent ?? '';

describe('heat levels', () => {
  it('keeps a small day visible: any day with use is at least level 1, and an empty day is level 0', () => {
    const values = [1, 10, 20, 2_000_000, 5, 0, 3];
    const cuts = heatCuts(values);
    expect(heatLevel(1, cuts)).toBeGreaterThanOrEqual(1);
    expect(heatLevel(0, cuts)).toBe(0);
    expect(heatLevel(2_000_000, cuts)).toBe(4);
  });

  it('spreads the days with use over the four levels, not the busiest day alone', () => {
    const values = Array.from({ length: 100 }, (_, i) => (i + 1) * 1000);
    const levels = values.map((v) => heatLevel(v, heatCuts(values)));
    const counts = [1, 2, 3, 4].map((l) => levels.filter((x) => x === l).length);
    expect(counts.every((c) => c >= 20)).toBe(true);
  });

  it('gives an empty range no cut points', () => {
    expect(heatCuts([0, 0])).toEqual([0, 0, 0]);
  });
});

describe('HeatGrid', () => {
  it('draws one focusable square per day of the range, each labelled with its date and figure', () => {
    const report = buildSampleReport({ days: 365 });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    const cells = cellsOf(el);
    expect(cells).toHaveLength(365);
    const busy = report.days.findIndex((d) => d.tokens > 0);
    expect(cells[busy]!.getAttribute('aria-label')).toContain(`${formatInt(report.days[busy]!.tokens)} tokens`);
  });

  it('labels an empty day as no use, and keeps it focusable', () => {
    const report = buildSampleReport({ days: 30 });
    const idle = report.days.findIndex((d) => d.tokens === 0);
    expect(idle).toBeGreaterThanOrEqual(0);
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    const cell = cellsOf(el)[idle]!;
    expect(cell.getAttribute('aria-label')).toMatch(/: no use$/);
    expect(cell.tabIndex).toBeGreaterThanOrEqual(-1);
  });

  it('shows the figure of a tapped day in the readout and reports the day chosen', () => {
    const report = buildSampleReport({ days: 30 });
    const onSelect = vi.fn();
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={onSelect} />);
    const index = report.days.findIndex((d) => d.tokens > 0);
    act(() => cellsOf(el)[index]!.click());
    expect(onSelect).toHaveBeenCalledWith(report.days[index]!.day);
    expect(readout(el)).toContain(`${formatInt(report.days[index]!.tokens)} tokens`);
  });

  it('says No use in the readout for an empty day', () => {
    const report = buildSampleReport({ days: 30, shape: 'empty' });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    act(() => cellsOf(el)[0]!.click());
    expect(readout(el)).toContain('No use');
  });

  it('moves focus with the arrow keys: a day up or down, a week left or right', () => {
    const report = buildSampleReport({ days: 30 });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    act(() => cellsOf(el)[5]!.focus());
    act(() => cellsOf(el)[5]!.click());
    key(el, 'ArrowDown');
    expect(cellsOf(el)[6]!.tabIndex).toBe(0);
    expect(readout(el)).toContain(report.days[6]!.tokens > 0 ? formatInt(report.days[6]!.tokens) : 'No use');
    key(el, 'ArrowRight');
    expect(cellsOf(el)[13]!.tabIndex).toBe(0);
    key(el, 'ArrowLeft');
    key(el, 'ArrowUp');
    expect(cellsOf(el)[5]!.tabIndex).toBe(0);
  });

  it('keeps exactly one square in the tab order, and stops at the ends', () => {
    const report = buildSampleReport({ days: 30 });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    expect(cellsOf(el).filter((c) => c.tabIndex === 0)).toHaveLength(1);
    key(el, 'Home');
    expect(cellsOf(el)[0]!.tabIndex).toBe(0);
    key(el, 'ArrowUp');
    expect(cellsOf(el)[0]!.tabIndex).toBe(0);
    key(el, 'End');
    expect(cellsOf(el)[29]!.tabIndex).toBe(0);
    key(el, 'ArrowDown');
    expect(cellsOf(el)[29]!.tabIndex).toBe(0);
  });

  it('draws an empty range as all no use, with a legend in words', () => {
    const report = buildSampleReport({ days: 365, shape: 'empty' });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    expect(cellsOf(el).every((c) => c.getAttribute('aria-label')?.endsWith('no use'))).toBe(true);
    expect(el.textContent).toContain('No use');
    expect(el.textContent).toContain('Less');
    expect(el.textContent).toContain('More');
  });
});
