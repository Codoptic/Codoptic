import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleReport, type SampleShape } from '../sample';
import { THEMES, themeById, DEFAULT_THEME_ID } from '../themes';
import { AnalyticsStage } from '../AnalyticsStage';
import { ThemePicker } from '../ThemePicker';
import { AnalyticsTable } from '../AnalyticsTable';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

class FakeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeObserver);
  vi.stubGlobal('IntersectionObserver', FakeObserver);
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
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

describe('themes', () => {
  it('has eight themes, Basic first in the picker, and Snake Crawl stays the default', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['basic', 'snake', 'iso', 'garden', 'constellation', 'terrain', 'race', 'rocket']);
    expect(themeById(DEFAULT_THEME_ID).name).toBe('Snake Crawl');
    expect(themeById('nope').id).toBe('snake');
  });

  for (const shape of ['empty', 'one-day', 'year'] as SampleShape[]) {
    for (const theme of THEMES) {
      for (const reduced of [false, true]) {
        it(`${theme.name} renders a ${shape} year (${reduced ? 'reduced motion' : 'with motion'}) without error`, () => {
          const report = buildSampleReport({ days: 365, shape });
          const el = mount(
            <AnalyticsStage report={report} theme={theme} dark={false} phone={false} reduced={reduced} rangeWord="the last year" />,
          );
          expect(el.querySelector('canvas, [role="img"]')).not.toBeNull();
          expect(el.textContent).toContain(theme.name);
        });
      }
    }
  }

  it('states the same total in the text as the report holds', () => {
    const report = buildSampleReport({ days: 365 });
    const el = mount(<AnalyticsStage report={report} theme={themeById('snake')} dark phone={false} reduced rangeWord="the last year" />);
    expect(el.textContent).toContain(report.totals.tokens.toLocaleString('en-AU'));
  });

  it('does not start an animation frame loop when reduced motion is on', () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', raf);
    mount(<AnalyticsStage report={buildSampleReport({ days: 365 })} theme={themeById('garden')} dark={false} phone={false} reduced rangeWord="the last year" />);
    expect(raf).not.toHaveBeenCalled();
  });

  it('runs the enter animation when motion is allowed', () => {
    const raf = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', raf);
    mount(<AnalyticsStage report={buildSampleReport({ days: 365 })} theme={themeById('garden')} dark={false} phone={false} reduced={false} rangeWord="the last year" />);
    expect(raf).toHaveBeenCalled();
  });

  it('reads a day with the arrow keys and clears it with Escape', () => {
    const report = buildSampleReport({ days: 30 });
    const el = mount(<AnalyticsStage report={report} theme={themeById('snake')} dark phone={false} reduced rangeWord="the last 30 days" />);
    const frame = el.querySelector('[role="status"]');
    const keyTarget = el.querySelector('canvas')!.parentElement!;
    act(() => {
      keyTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(frame?.textContent).toContain(report.days[0]!.day);
    act(() => {
      keyTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(frame?.textContent).toContain('Hover a day');
  });
});

describe('theme picker', () => {
  it('shows every theme as a choice and reports the one picked', () => {
    const onChange = vi.fn();
    const el = mount(<ThemePicker report={buildSampleReport({ days: 90 })} dark={false} value="snake" onChange={onChange} />);
    const radios = el.querySelectorAll('[role="radio"]');
    expect(radios).toHaveLength(8);
    expect(radios[1]!.getAttribute('aria-checked')).toBe('true');
    act(() => (radios[3] as HTMLButtonElement).click());
    expect(onChange).toHaveBeenCalledWith('garden');
  });
});

describe('table', () => {
  it('has a row for every day and a totals row equal to the report', () => {
    const report = buildSampleReport({ days: 30 });
    const el = mount(<AnalyticsTable report={report} />);
    act(() => el.querySelector<HTMLButtonElement>('button')!.click());
    const rows = el.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(30);
    const total = el.querySelector('tfoot tr td');
    expect(total?.textContent).toBe(report.totals.tokens.toLocaleString('en-AU'));
  });
});

describe('theme picker by keyboard', () => {
  it('moves with the arrow keys and is one stop for Tab', () => {
    const onChange = vi.fn();
    const el = mount(<ThemePicker report={buildSampleReport({ days: 30 })} dark={false} value="snake" onChange={onChange} />);
    const radios = [...el.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.filter((radio) => radio.tabIndex === 0)).toEqual([radios[1]]);
    act(() => void radios[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(onChange).toHaveBeenCalledWith('basic');
    expect(document.activeElement).toBe(radios[0]);
  });
});
