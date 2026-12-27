import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { runLayout } from '@/lib/layout/strategies';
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
