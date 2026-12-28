import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MissionView } from '@/lib/code-space/runtime/goalStore';
import type { RunGoal } from '@/lib/code-space/runInfo';
import { MissionPanel } from '../MissionPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mission(over: Partial<MissionView> = {}): MissionView {
  return {
    file: '.codoptic/missions/2026-12-27-export.md',
    doneWhen: [
      { text: 'Export works', state: 'shown' },
      { text: 'Tests pass', state: 'open' },
      { text: 'Docs updated', state: 'waiting' },
      { text: 'Old thing kept', state: 'shown' },
    ],
    checks: [{ command: 'npm test', by: 'project', result: 'failed', at: Date.parse('2026-12-27T10:00:00') }],
    items: [{ text: 'Flaky fixture', state: 'open' }],
    outOfScope: ['Mobile layout'],
    rounds: [
      { n: 1, at: Date.parse('2026-12-27T09:00:00'), ms: 120_000, shown: 1, of: 4, failed: ['npm test'], files: 2, note: 'Export is in' },
      { n: 2, at: Date.parse('2026-12-27T10:00:00'), ms: 90_000, shown: 2, of: 4, failed: [], files: 1, note: 'Still missing tests' },
    ],
    roundCount: 2,
    ...over,
  };
}

function goal(over: Partial<MissionView> = {}, extra: Partial<RunGoal> = {}): RunGoal {
  return { condition: 'Export works', status: 'active', maxMs: 3_600_000, usedMs: 7_200_000, checkCount: 2, mission: mission(over), ...extra };
}

function render(value: RunGoal, onOpenFile = vi.fn()) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<MissionPanel goal={value} onOpenFile={onOpenFile} />));
  return { container, onOpenFile };
}

function update(value: RunGoal) {
  act(() => root?.render(<MissionPanel goal={value} onOpenFile={vi.fn()} />));
}

const toggle = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button[aria-expanded]')!;

describe('MissionPanel', () => {
  it('closed, shows one line with the points shown of all, the round, the time worked and what it does now', () => {
    const { container } = render(goal());
    const line = toggle(container).textContent ?? '';
    expect(line).toContain('2 of 4 points shown');
    expect(line).toContain('round 2');
    expect(line).toContain('2 h worked');
    expect(line).toContain('Working towards the goal');
    expect(toggle(container).getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('2');
  });

  it('tells the three point states apart by words, and puts the points not yet shown first', () => {
    const { container } = render(goal());
    act(() => toggle(container).click());
    const items = Array.from(container.querySelectorAll('ul')[0]!.querySelectorAll('li'));
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Tests pass'), expect.stringContaining('Docs updated'), expect.stringContaining('Export works'), expect.stringContaining('Old thing kept'),
    ]);
    expect(items[0]!.textContent).toContain('Not yet');
    expect(items[1]!.textContent).toContain('Not checked yet');
    expect(items[2]!.textContent).toContain('Shown');
  });

  it('shows the checks with their last result, the found items, the out of scope list and the rounds newest first', () => {
    const { container } = render(goal());
    act(() => toggle(container).click());
    const text = container.textContent ?? '';
    expect(text).toContain('npm test');
    expect(text).toContain('Failed');
    expect(text).toContain('Flaky fixture');
    expect(text).toContain('Mobile layout');
    const rounds = Array.from(container.querySelectorAll('button[aria-expanded]')).slice(1).map((button) => button.textContent ?? '');
    expect(rounds[0]).toContain('Round 2');
    expect(rounds[1]).toContain('Round 1');
  });

  it('opens the mission document in the editor', () => {
    const { container, onOpenFile } = render(goal());
    act(() => toggle(container).click());
    const open = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Open the mission document')!;
    act(() => open.click());
    expect(onOpenFile).toHaveBeenCalledWith('.codoptic/missions/2026-12-27-export.md');
  });

  it('updates when a new event brings new facts', () => {
    const { container } = render(goal());
    update(goal({ doneWhen: [
      { text: 'Export works', state: 'shown' }, { text: 'Tests pass', state: 'shown' }, { text: 'Docs updated', state: 'open' }, { text: 'Old thing kept', state: 'shown' },
    ] }, { usedMs: 9_000_000 }));
    expect(toggle(container).textContent).toContain('3 of 4 points shown');
    expect(toggle(container).textContent).toContain('2 h 30 min worked');
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('3');
  });

  it('shows nothing for a goal without a mission', () => {
    const { container } = render({ condition: 'Ship it', status: 'active', maxMs: 1000, usedMs: 0, checkCount: 0 });
    expect(container.innerHTML).toBe('');
  });

  it('says so when the mission is not in the project folder', () => {
    const { container } = render(goal({ file: undefined }));
    act(() => toggle(container).click());
    expect(container.textContent).toContain('no document to open');
  });
});
