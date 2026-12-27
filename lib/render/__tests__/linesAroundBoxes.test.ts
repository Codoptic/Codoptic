import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { runLayout } from '@/lib/layout/strategies';
import { groupTitleSize, groupTitleWithin } from '@/lib/layout/measure';
import { edgeLaneOffsets, routeEdgePath } from '../edgePath';

/** How many lines of an example run through one of their own two boxes, and through any other. */
async function crossings(name: string) {
  const diagram = compile(readFileSync(join(__dirname, '../../../examples', name), 'utf8'));
  const laid = await runLayout(diagram, 'auto');
  const lanes = edgeLaneOffsets(diagram.edges);
  const found = { lines: 0, own: 0, others: 0 };
  for (const edge of diagram.edges) {
    const points = routeEdgePath(edge, laid, undefined, lanes.get(edge.id) ?? 0)?.points ?? [];
    const hit = diagram.nodes.filter((node) => {
      const box = laid.nodes.get(node.id)!;
      return points.slice(1).some((b, index) => {
        const a = points[index]!;
        return Math.max(a.x, b.x) > box.x + 2 && Math.min(a.x, b.x) < box.x + box.width - 2 && Math.max(a.y, b.y) > box.y + 2 && Math.min(a.y, b.y) < box.y + box.height - 2;
      });
    });
    found.lines += 1;
    if (hit.some((node) => node.id === edge.source || node.id === edge.target)) found.own += 1;
    if (hit.some((node) => node.id !== edge.source && node.id !== edge.target)) found.others += 1;
  }
  return found;
}

describe('lines go round boxes', () => {
  it.each(['uml.txt', 'tiny-flow.txt', 'flow.txt', 'codoptic-how-it-works.txt'])('in %s', async (name) => {
    const { lines, own, others } = await crossings(name);
    expect(own).toBe(0);
    // In a crowded picture a few still have no free way within reach.
    expect(others / lines).toBeLessThan(0.04);
  }, 30_000);
});

describe('lines and titles at a box', () => {
  it('draws a line from a box to itself, outside the box', async () => {
    const diagram = compile('A\nB\nA > A: again\nA > B');
    const laid = await runLayout(diagram, 'auto');
    const loop = diagram.edges.find((edge) => edge.source === edge.target)!;
    const { points } = routeEdgePath(loop, laid)!;
    const box = laid.nodes.get(loop.source)!;
    expect(points).toHaveLength(5);
    expect(points[0]!.x).toBeCloseTo(box.x + box.width);
    expect(points[4]!.y).toBeCloseTo(box.y);
  });

  it('spreads twelve lines on short sides, with at most two at one point', async () => {
    const names = Array.from({ length: 12 }, (_, index) => `T${index}`);
    const diagram = compile(`Hub\n${names.join('\n')}\n${names.map((name) => `Hub > ${name}`).join('\n')}`);
    const laid = await runLayout(diagram, 'auto');
    const lanes = edgeLaneOffsets(diagram.edges);
    const starts = diagram.edges.map((edge) => routeEdgePath(edge, laid, undefined, lanes.get(edge.id) ?? 0)!.points[0]!);
    expect(new Set(starts.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)).size).toBeGreaterThanOrEqual(11);
  });

  it('makes a group wide enough for its title, and shortens a title only where the group is narrower', async () => {
    const title = 'Customer Onboarding and Identity Verification Platform';
    for (const direction of ['DOWN', 'RIGHT'] as const) {
      const diagram = compile(`${title} {\n  Api\n}`);
      const laid = await runLayout(diagram, 'auto', { direction });
      const box = laid.groups.get(diagram.groups[0]!.id)!;
      expect(box.width).toBeGreaterThanOrEqual(groupTitleSize(title).width + 20);
      expect(box.height).toBeLessThan(200);
    }
    expect(groupTitleWithin(title, 1_000).title).toBe(title);
    const short = groupTitleWithin(title, 200);
    expect(short.width).toBeLessThanOrEqual(200);
    expect(short.title.endsWith('…')).toBe(true);
  });
});
