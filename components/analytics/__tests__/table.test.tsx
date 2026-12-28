import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AnalyticsTable } from '../AnalyticsTable';
import { buildSampleReport } from '../sample';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const report = buildSampleReport({ days: 90 });
const days = () => [...container!.querySelectorAll('tbody th')].map((cell) => cell.textContent);

describe('the figures table', () => {
  it('starts with the recent days, newest first, and shows every day on request', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<AnalyticsTable report={report} />));
    expect(days()).toHaveLength(14);
    expect(days()[0]).toBe(report.days.at(-1)!.day);
    const more = container.querySelector('button')!;
    expect(more.getAttribute('aria-label') ?? more.textContent).toMatch(/All 90 days/);
    act(() => more.click());
    expect(days()).toHaveLength(90);
    expect(days().at(-1)).toBe(report.days[0]!.day);
  });
});
