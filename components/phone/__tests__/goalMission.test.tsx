import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MissionView } from '@/lib/code-space/runtime/goalStore';
import { GoalMission } from '../GoalMission';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const mission: MissionView = {
  file: '.codoptic/missions/2026-12-27-export.md',
  doneWhen: [
    { text: 'Export works', state: 'shown' },
    { text: 'Tests pass', state: 'open' },
    { text: 'Docs updated', state: 'waiting' },
  ],
  checks: [{ command: 'npm test', by: 'agent', result: 'passed', at: Date.parse('2026-12-27T10:00:00') }],
  items: [],
  outOfScope: ['Mobile layout'],
  rounds: [{ n: 4, at: Date.parse('2026-12-27T10:00:00'), ms: 60_000, shown: 1, of: 3, failed: [], files: 1, note: 'Waiting on tests' }],
  roundCount: 4,
};

function render(value: MissionView) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<GoalMission mission={value} worked="12 min" doing="Working towards the goal" />));
  return container;
}

describe('GoalMission on the phone', () => {
  it('closed: one line with the counts and a thin bar, every target 44px tall', () => {
    const el = render(mission);
    const button = el.querySelector('button')!;
    expect(button.textContent).toContain('1 of 3 points shown · round 4 · 12 min worked · Working towards the goal');
    expect(button.className).toContain('min-h-11');
    expect(el.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('1');
    expect(el.querySelector('[role="progressbar"]')?.getAttribute('aria-valuemax')).toBe('3');
  });

  it('opens a sheet with the same sections, points not yet shown first', () => {
    const el = render(mission);
    act(() => el.querySelector('button')!.click());
    const dialog = document.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    const headings = Array.from(dialog.querySelectorAll('h3')).map((item) => item.textContent);
    expect(headings).toEqual(['Done when', 'Checks', 'Found on the way', 'Out of scope', 'Last rounds']);
    const points = Array.from(dialog.querySelectorAll('ul')[0]!.querySelectorAll('li')).map((item) => item.textContent ?? '');
    expect(points[0]).toContain('Tests pass');
    expect(points[0]).toContain('Not yet');
    expect(points[1]).toContain('Not checked yet');
    expect(points[2]).toContain('Export works');
  });
});
