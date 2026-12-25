import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { layout } from '../elk';

const boxes = (count: number) => Array.from({ length: count }, (_, index) => `  Box ${index}`).join('\n');

describe('a group of boxes with no lines between them', () => {
  it('is set out in rows inside its group, with none on top of another', async () => {
    const diagram = compile(`Outside\nMany {\n${boxes(12)}\n}\nOutside > Box 3`);
    const result = await layout(diagram);
    const group = result.groups.get(diagram.groups[0]!.id)!;
    expect(group.width / group.height).toBeLessThan(3);
    const placed = diagram.groups[0]!.children.map((id) => result.nodes.get(id)!);
    expect(placed).toHaveLength(12);
    placed.forEach((box, index) => {
      expect(box.x).toBeGreaterThanOrEqual(group.x);
      expect(box.x + box.width).toBeLessThanOrEqual(group.x + group.width);
      expect(box.y + box.height).toBeLessThanOrEqual(group.y + group.height);
      for (const other of placed.slice(index + 1)) {
        expect(box.x + box.width <= other.x || other.x + other.width <= box.x || box.y + box.height <= other.y || other.y + other.height <= box.y).toBe(true);
      }
    });
  });

  it('leaves a flow as it was', async () => {
    const chain = compile(`Flow {\n${boxes(6)}\n}\n${[0, 1, 2, 3, 4].map((n) => `Box ${n} > Box ${n + 1}`).join('\n')}`);
    const laid = await layout(chain);
    const flow = laid.groups.get(chain.groups[0]!.id)!;
    expect(flow.height).toBeGreaterThan(flow.width);
  });
});
