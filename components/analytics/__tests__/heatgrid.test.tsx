import { readFileSync } from 'node:fs';
import path from 'node:path';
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  it('gives every day a pointer target 24px across, 4.5px past each 15px square', () => {
    const report = buildSampleReport({ days: 30 });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    const cell = cellsOf(el)[0]!;
    // The target is the square's ::before, so the class carries the 24px size: 15px square + 2 × 4.5px.
    expect(cell.className).toContain('before:-inset-[4.5px]');
  });

  it('steps to the previous and next day with 44px buttons', () => {
    const report = buildSampleReport({ days: 30 });
    const el = mount(<HeatGrid days={report.days} selected={null} onSelect={() => {}} />);
    act(() => cellsOf(el)[5]!.click());
    const before = readout(el);
    const next = el.querySelector<HTMLButtonElement>('button[aria-label="Next day"]')!;
    expect(next.className).toContain('!h-11');
    expect(next.className).toContain('!w-11');
    act(() => next.click());
    expect(readout(el)).not.toBe(before);
    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Previous day"]')!.click());
    expect(readout(el)).toBe(before);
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

const year = () => buildSampleReport({ days: 365, end: '2026-12-27' }).days;
const grid = (el: HTMLElement) => el.querySelector<HTMLDivElement>('[role="group"]')!;
const scrollerOf = (el: HTMLElement) => grid(el).parentElement as HTMLDivElement;
const card = (el: HTMLElement) => el.querySelector<HTMLDivElement>('[role="tooltip"]');
const rerender = (node: React.ReactElement) => act(() => root?.render(node));
const hover = (cell: HTMLElement) => act(() => { cell.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); });
const rect = (left: number, width: number) => ({ left, width, right: left + width, top: 0, bottom: 11, height: 11, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;

describe('HeatGrid on a narrow screen', () => {
  it('makes the grid as wide as its narrowest columns, so the weekday names can stick', () => {
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    const cols = grid(el).style.gridTemplateColumns.match(/repeat\((\d+)/)![1];
    expect(grid(el).style.minWidth).toBe(`calc(30px + ${cols} * (var(--heat-min) + 3px))`);
  });

  it('keeps a focused day clear of the stuck names, with nothing showing to their left', () => {
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    expect(scrollerOf(el).style.scrollPaddingLeft).toBe('33px');
    expect(scrollerOf(el).className.split(' ')).not.toContain('p-0.5');
  });

  it('scrolls a day focused from the keyboard fully into view, and leaves a clicked one where it is', () => {
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    const into = vi.fn();
    const byKeyboard = vi.spyOn(cellsOf(el)[100]!, 'matches').mockReturnValue(true);
    cellsOf(el)[100]!.scrollIntoView = into;
    act(() => cellsOf(el)[100]!.focus());
    expect(byKeyboard).toHaveBeenCalledWith(':focus-visible');
    expect(into).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    // Scrolling under a pressed mouse button would move the day away and lose the click.
    const moved = vi.fn();
    vi.spyOn(cellsOf(el)[101]!, 'matches').mockReturnValue(false);
    cellsOf(el)[101]!.scrollIntoView = moved;
    act(() => cellsOf(el)[101]!.focus());
    expect(moved).not.toHaveBeenCalled();
  });

  it('keeps the newest weeks in view when resized, unless the person scrolled away', () => {
    let resized = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb; } observe() {} disconnect() {} });
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    const sc = scrollerOf(el);
    let scrollLeft = 0;
    let clientWidth = 800;
    Object.defineProperty(sc, 'scrollWidth', { configurable: true, get: () => 800 });
    Object.defineProperty(sc, 'clientWidth', { configurable: true, get: () => clientWidth });
    Object.defineProperty(sc, 'scrollLeft', { configurable: true, get: () => scrollLeft, set: (v: number) => { scrollLeft = Math.max(0, Math.min(v, 800 - clientWidth)); } });
    act(() => resized());
    clientWidth = 300;
    act(() => resized());
    expect(scrollLeft).toBe(500);
    // The person goes back to older weeks: a later resize leaves them there.
    scrollLeft = 100;
    act(() => { sc.dispatchEvent(new Event('scroll')); });
    clientWidth = 280;
    act(() => resized());
    expect(scrollLeft).toBe(100);
    // Back at the newest end, it follows again.
    scrollLeft = 520;
    act(() => { sc.dispatchEvent(new Event('scroll')); });
    clientWidth = 250;
    act(() => resized());
    expect(scrollLeft).toBe(550);
  });
});

describe('HeatGrid card', () => {
  it('stays with the focused day when moving focus scrolls the calendar', () => {
    const days = year();
    const el = mount(<HeatGrid days={days} selected={null} onSelect={() => {}} />);
    act(() => cellsOf(el)[100]!.focus());
    act(() => { scrollerOf(el).dispatchEvent(new Event('scroll')); });
    expect(card(el)).not.toBeNull();
  });

  it('closes a hover card when the calendar scrolls under the pointer', () => {
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    hover(cellsOf(el)[100]!);
    expect(card(el)).not.toBeNull();
    act(() => { scrollerOf(el).dispatchEvent(new Event('scroll')); });
    expect(card(el)).toBeNull();
  });

  it('closes a card opened by the mouse on Escape, wherever focus is', () => {
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    hover(cellsOf(el)[100]!);
    expect(card(el)).not.toBeNull();
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(card(el)).toBeNull();
  });

  it('keeps the card inside the calendar by its real width', () => {
    const days = year();
    const el = mount(<HeatGrid days={days} selected={null} onSelect={() => {}} />);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === cellsOf(el)[0]) return rect(33, 12);
      if (this === cellsOf(el)[364]) return rect(380, 12);
      return rect(0, 400);
    });
    hover(cellsOf(el)[0]!);
    expect(card(el)!.style.left).toBe('60px');
    hover(cellsOf(el)[364]!);
    expect(card(el)!.style.left).toBe('340px');
  });
});

describe('HeatGrid selection', () => {
  it('moves the readout and the tab stop to a day chosen from outside', () => {
    const days = buildSampleReport({ days: 30 }).days;
    const el = mount(<HeatGrid days={days} selected={null} onSelect={() => {}} />);
    act(() => cellsOf(el)[5]!.click());
    rerender(<HeatGrid days={days} selected={days[5]!.day} onSelect={() => {}} />);
    rerender(<HeatGrid days={days} selected={days[20]!.day} onSelect={() => {}} />);
    expect(cellsOf(el)[20]!.tabIndex).toBe(0);
    expect(readout(el)).toContain(days[20]!.tokens > 0 ? formatInt(days[20]!.tokens) : 'No use');
    expect(cellsOf(el).filter((c) => c.tabIndex === 0)).toHaveLength(1);
  });

  it('marks the chosen day as pressed, not as the current date', () => {
    const days = buildSampleReport({ days: 30 }).days;
    const el = mount(<HeatGrid days={days} selected={days[4]!.day} onSelect={() => {}} />);
    expect(cellsOf(el).map((c) => c.getAttribute('aria-pressed'))).toEqual(days.map((_, i) => String(i === 4)));
    expect(el.querySelector('[aria-current]')).toBeNull();
  });

  it('marks squares and legend with their level, for the forced-colors styles', () => {
    const el = mount(<HeatGrid days={year()} selected={null} onSelect={() => {}} />);
    expect(cellsOf(el).every((c) => /^[0-4]$/.test(c.dataset.heat ?? ''))).toBe(true);
    expect(el.querySelectorAll('span[data-heat]')).toHaveLength(5);
  });

  // 1 November 2026 is a Sunday, so the month starts a column: the last one, or the one before it a week later.
  it.each(['2026-11-01', '2026-11-08'])('ends a month name that starts at the far end (data to %s) at the last column, so it adds no sideways scroll', (end) => {
    const el = mount(<HeatGrid days={buildSampleReport({ days: 365, end }).days} selected={null} onSelect={() => {}} />);
    const cols = Number(grid(el).style.gridTemplateColumns.match(/repeat\((\d+)/)![1]);
    const names = Array.from(grid(el).querySelectorAll<HTMLSpanElement>(':scope > span')).filter((s) => s.style.gridRow.startsWith('1') && !s.style.gridRow.includes('-1') && s.textContent);
    expect(names.at(-1)!.textContent).toBe('Nov');
    expect(names.at(-1)!.className).toContain('justify-end');
    expect(names.at(-1)!.style.gridColumn).toBe(String(cols + 1));
    expect(names[0]!.className).not.toContain('justify-end');
  });
});

describe('heat colours', () => {
  const css = readFileSync(path.resolve(import.meta.dirname, '../../../app/globals.css'), 'utf8');
  const block = (from: string) => css.slice(css.indexOf(from), css.indexOf('\n}', css.indexOf(from)));
  const colour = (theme: string, name: string) => theme.match(new RegExp(`${name}: (\\d+) (\\d+) (\\d+);`))!.slice(1).map(Number);
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: number[], b: number[]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };

  it.each([['dark', "[data-theme='dark'] {"], ['light', "[data-theme='light'] {"]])('%s: every used level is 3:1 on the card, and each step is clearly apart', (_, selector) => {
    const theme = block(selector!);
    const ground = colour(theme, '--ink-900');
    const ratios = [0, 1, 2, 3, 4].map((l) => contrast(colour(theme, `--heat-${l}`), ground));
    expect(ratios[0]!).toBeGreaterThan(1.1);
    expect(ratios[0]!).toBeLessThan(1.5);
    for (const l of [1, 2, 3, 4]) {
      expect(ratios[l]!).toBeGreaterThanOrEqual(3);
      const [r, g, b] = colour(theme, `--heat-${l}`);
      expect(g!).toBeGreaterThan(Math.max(r!, b!));
    }
    for (const l of [2, 3, 4]) expect(ratios[l]! / ratios[l - 1]!).toBeGreaterThanOrEqual(1.35);
  });
});
