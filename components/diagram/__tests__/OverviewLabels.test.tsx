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
  it('moves a name just above its group when a box is in the corner', () => {
    const box = { x: 0, y: 0, width: 300, height: 100 };
    const app = overviewLabels(groups, (id) => BOXES[id] ?? null, { x: 0, y: 200, scale: 0.1 }, [box]).find((label) => label.name === 'App');
    expect(app).toBeDefined();
    expect(app!.top + 24).toBeLessThanOrEqual(200 + BOXES[app!.id]!.y * 0.1);
  });
  it('keeps a name whole inside the canvas when its group reaches past the edge, and leaves an unseen group alone', () => {
    const [app] = overviewLabels([groups[2]!], (id) => BOXES[id] ?? null, { x: -150, y: 40, scale: 0.1 }, [], 300);
    expect(app!.left).toBeGreaterThanOrEqual(0);
    const [far] = overviewLabels([groups[2]!], (id) => BOXES[id] ?? null, { x: -900, y: 40, scale: 0.1 }, [], 300);
    expect(far!.left).toBeLessThan(0);
  });
  it('keeps a name in view when its group starts above the canvas, and gives a long or wide-lettered name its room', () => {
    const long = { id: 'app', name: 'Customer Onboarding and Identity', depth: 0 };
    const [app] = overviewLabels([long], (id) => BOXES[id] ?? null, { x: 0, y: -150, scale: 0.1 }, [], 500, 400);
    expect(app!.top).toBeGreaterThanOrEqual(0);
    expect(app!.width).toBeGreaterThan(200);
    const [wide] = overviewLabels([{ ...long, name: '注文管理システム画面' }], (id) => BOXES[id] ?? null, { x: 0, y: 0, scale: 0.1 }, [], 500, 400);
    expect(wide!.width).toBeGreaterThan(130);
    const [narrow] = overviewLabels([long], (id) => BOXES[id] ?? null, { x: 0, y: 0, scale: 0.1 }, [], 120, 400);
    expect(narrow!.left + narrow!.width).toBeLessThanOrEqual(120);
  });
  it('leaves out a name when a box covers every free spot', () => {
    const wall = { x: -50_000, y: -50_000, width: 100_000, height: 100_000 };
    expect(overviewLabels(groups, (id) => BOXES[id] ?? null, { x: 0, y: 0, scale: 0.1 }, [wall])).toEqual([]);
  });
  it('skips a group that is not laid out yet', () => {
    expect(overviewLabels(groups, () => null, { x: 0, y: 0, scale: 0.1 })).toEqual([]);
  });
});
