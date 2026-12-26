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
  it('names outer groups first and leaves out a name that would cover one', () => {
    const labels = overviewLabels(groups, (id) => BOXES[id] ?? null, { x: 0, y: 0, scale: 0.1 });
    expect(labels.map((label) => label.name)).toEqual(['App', 'Run history']);
    expect(labels[0]!.left + labels[0]!.width / 2).toBeCloseTo(200);
  });
  it('skips a group that is not laid out yet', () => {
    expect(overviewLabels(groups, () => null, { x: 0, y: 0, scale: 0.1 })).toEqual([]);
  });
});
