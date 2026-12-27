import { describe, expect, it } from 'vitest';
import { overviewLabels } from '../OverviewLabels';

const BOXES: Record<string, { x: number; y: number; width: number; height: number }> = {
  app: { x: 0, y: 0, width: 4000, height: 2000 },
  pages: { x: 1500, y: 900, width: 1000, height: 300 },
  store: { x: 0, y: 5000, width: 2000, height: 1000 },
};

describe('overviewLabels', () => {
  const groups = [
    { id: 'pages', name: 'Pages', depth: 1 },
    { id: 'store', name: 'Store', label: 'Run history', depth: 0 },
    { id: 'app', name: 'App', depth: 0 },
  ];
  it('names outer groups first, in the top corner of each group, and leaves out a name that would cover another', () => {
    const labels = overviewLabels(groups, (id) => BOXES[id] ?? null, { x: 0, y: 0, scale: 0.1 });
    expect(labels.map((label) => label.name)).toEqual(['App', 'Run history', 'Pages']);
    expect(labels[0]!.left).toBeCloseTo(1);
    expect(labels[0]!.top).toBeCloseTo(0.8);
  });
  it('leaves out a name that would sit on a box', () => {
    const box = { x: 0, y: 0, width: 300, height: 100 };
    const labels = overviewLabels(groups, (id) => BOXES[id] ?? null, { x: 0, y: 0, scale: 0.1 }, [box]);
    expect(labels.map((label) => label.name)).not.toContain('App');
  });
  it('skips a group that is not laid out yet', () => {
    expect(overviewLabels(groups, () => null, { x: 0, y: 0, scale: 0.1 })).toEqual([]);
  });
});
