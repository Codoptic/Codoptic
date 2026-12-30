import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { splitDiagramIntoLayers } from '../splitLayer';

/** Builds `count` top-level groups, each with two nodes, chained by one edge between neighbours. */
function denseGroupsDsl(count: number): string {
  const groups = Array.from(
    { length: count },
    (_, g) => `G${g} [color: blue] {\n  G${g} A [color: blue]\n  G${g} B [color: blue]\n}`,
  );
  const edges = Array.from({ length: count - 1 }, (_, g) => `G${g} A > G${g + 1} A`);
  return [...groups, ...edges].join('\n');
}

describe('splitDiagramIntoLayers', () => {
  it('returns the whole diagram as one sub-layer when there are no roots', () => {
    const { layers, reason } = splitDiagramIntoLayers(compile(''), 'Empty');

    expect(layers).toEqual([]);
    expect(reason).toMatch(/empty/i);
  });

  it('splits inside a single top-level group, keeping its frame in every part', () => {
    const diagram = compile('Solo [color: blue] {\n  Inner A [color: blue]\n  Inner B [color: blue]\n}\nInner A > Inner B');

    const result = splitDiagramIntoLayers(diagram, 'Base');

    expect(result.reason).toBeUndefined();
    expect(result.layers).toHaveLength(2);
    for (const layer of result.layers) {
      const reparsed = compile(layer.dsl);
      expect(reparsed.groups.map((g) => g.label ?? g.name)).toEqual(['Solo']);
      expect(reparsed.nodes).toHaveLength(1);
    }
    expect(result.droppedEdges).toBe(1);
  });

  it('says why it cannot split a diagram whose top level is one node', () => {
    const diagram = compile('Solo [color: blue]');

    const result = splitDiagramIntoLayers(diagram, 'Base');

    expect(result.layers).toEqual([]);
    expect(result.reason).toMatch(/nothing to split/i);
  });

  it('reports how many arrows between parts were not drawn', () => {
    const diagram = compile('Left [color: blue]\nRight [color: green]\nLeft > Right');

    const result = splitDiagramIntoLayers(diagram, 'Pair');

    expect(result.droppedEdges).toBe(1);
  });

  it('splits exactly two roots into two non-empty parts, one root each', () => {
    const diagram = compile('Left [color: blue]\nRight [color: green]\nLeft > Right');

    const { layers } = splitDiagramIntoLayers(diagram, 'Pair');

    expect(layers.map((l) => l.name)).toEqual(['Pair #1', 'Pair #2']);
    expect(layers.map((l) => l.description)).toEqual([
      'Part 1 of 2 — split from "Pair"',
      'Part 2 of 2 — split from "Pair"',
    ]);
    expect(layers.map((l) => compile(l.dsl).nodes.length)).toEqual([1, 1]);
  });

  it('keeps only intra-partition edges and records the dropped ones as cross-references', () => {
    const diagram = compile('Left [color: blue]\nRight [color: green]\nLeft > Right');

    const [first, second] = splitDiagramIntoLayers(diagram, 'Pair').layers;

    expect(compile(first!.dsl).edges).toHaveLength(0);
    expect(compile(second!.dsl).edges).toHaveLength(0);
    expect(first!.dsl).toContain('// cross-ref: Left → Right (other partition)');
    expect(second!.dsl).toContain('// cross-ref: Left → Right (other partition)');
  });

  it('keeps an edge whose endpoints share a partition', () => {
    const diagram = compile('A [color: blue]\nB [color: blue]\nC [color: blue]\nA > C\nB > C');

    const { layers } = splitDiagramIntoLayers(diagram, 'Tri');

    // Round-robin over roots [A, B, C] with k = 2 puts A and C together, so A > C survives and B > C is dropped.
    const totalEdges = layers.reduce((sum, l) => sum + compile(l.dsl).edges.length, 0);
    expect(totalEdges).toBe(1);
    expect(compile(layers[0]!.dsl).edges.map((e) => `${e.source}>${e.target}`)).toEqual(['a>c']);
    expect(layers.every((l) => compile(l.dsl).diagnostics.every((d) => d.severity !== 'error'))).toBe(true);
  });

  it('splits a large diagram into at most 10 parts and places every root in exactly one part', () => {
    const diagram = compile(denseGroupsDsl(24));

    const { layers } = splitDiagramIntoLayers(diagram, 'Big');

    expect(layers.length).toBeGreaterThanOrEqual(2);
    expect(layers.length).toBeLessThanOrEqual(10);
    const rootCount = layers.reduce((sum, l) => sum + compile(l.dsl).roots.length, 0);
    expect(rootCount).toBe(diagram.roots.length);
    for (const layer of layers) {
      expect(compile(layer.dsl).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    }
  });

  it('never produces more parts than there are roots', () => {
    const diagram = compile(denseGroupsDsl(3));

    const { layers } = splitDiagramIntoLayers(diagram, 'Few');

    expect(layers.length).toBeLessThanOrEqual(3);
  });

  it('keeps two roots that share a display name as separate parts', () => {
    const diagram = compile('Api [color: blue]\nApi [color: green]');

    const { layers } = splitDiagramIntoLayers(diagram, 'Dup');

    expect(layers).toHaveLength(2);
    const roots = layers.map((l) => compile(l.dsl).roots.length);
    expect(roots).toEqual([1, 1]);
  });
});
