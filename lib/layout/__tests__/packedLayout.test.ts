import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { layout, type LayoutRect } from '../elk';
import { layoutPacked, mayPack, packedIsBetter } from '../packedLayout';
import { runLayout } from '../strategies';

const example = (name: string) => compile(readFileSync(join(__dirname, '../../../examples', name), 'utf8'));
const apart = (a: LayoutRect, b: LayoutRect) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
const within = (a: LayoutRect, b: LayoutRect) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;

describe('a large diagram with many lines between its groups', () => {
  const diagram = example('codoptic-how-it-works.txt');

  it('is packed into far less space, every part inside its own group and none on top of another', async () => {
    const packed = await runLayout(diagram, 'auto');
    const layered = await layout(diagram, { layerSpacing: 64, nodeNodeSpacing: 36 });
    expect(packedIsBetter(packed, layered)).toBe(true);
    expect(packed.nodes.size).toBe(diagram.nodes.length);
    expect(packed.groups.size).toBe(diagram.groups.length);
    const rect = (id: string) => (packed.nodes.get(id) ?? packed.groups.get(id))!;
    const wrong: string[] = [];
    for (const siblings of [diagram.roots, ...diagram.groups.map((group) => group.children)])
      siblings.forEach((id, index) => siblings.slice(index + 1).forEach((other) => apart(rect(id), rect(other)) || wrong.push(`${id} is on ${other}`)));
    for (const group of diagram.groups) for (const id of group.children) if (!within(rect(id), rect(group.id))) wrong.push(`${id} is outside ${group.id}`);
    expect(wrong).toEqual([]);
  });

  it('also sets out boxes that sit beside groups or in no group', async () => {
    const mixed = compile('Loose\nOuter {\n  Beside\n  Inner {\n    One\n    Two\n  }\n}\nLoose > One\nBeside > Two');
    const packed = await layoutPacked(mixed);
    expect(packed.nodes.size).toBe(4);
    expect(packed.groups.size).toBe(2);
    expect([...packed.nodes.values(), ...packed.groups.values()].every((box) => box.x >= 0 && box.y >= 0 && box.width > 0)).toBe(true);
  });
});

it('leaves small diagrams and sequences to the layered layout', () => {
  expect(mayPack(example('tiny-flow.txt'))).toBe(false);
  expect(mayPack(example('uml.txt'))).toBe(false);
  expect(mayPack(example('sequence.txt'))).toBe(false);
});
