import { readdirSync, readFileSync } from 'node:fs';
import { checkDiagramDsl, formatDiagramCheck } from '../check';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from '../parser';
import { compile } from '../compiler';

const dir = join(__dirname, '../../../examples');
const samples = readdirSync(dir).filter((name) => name.endsWith('.txt'));

describe('the shipped example diagrams', () => {
  it('has samples to check', () => {
    expect(samples.length).toBeGreaterThan(0);
  });

  it.each(samples)('%s parses without errors', (name) => {
    const { diagnostics } = parse(readFileSync(join(dir, name), 'utf8'));
    const errors = diagnostics.filter((d) => d.severity === 'error');
    expect(errors.map((d) => `${d.line}:${d.column} ${d.message}`)).toEqual([]);
  });
});

it('the shipped examples name only icons the editor can draw', () => {
  for (const name of samples) {
    const issues = formatDiagramCheck(checkDiagramDsl(readFileSync(join(dir, name), 'utf8')));
    expect(issues, name).not.toContain('Icons the editor cannot draw');
  }
});

/** Group, node and edge counts of each shipped example as compiled before shapes, class boxes and sequence mode existed. */
const COUNTS_BEFORE_SHAPES: Record<string, [groups: number, nodes: number, edges: number]> = {
  'flow.txt': [16, 99, 160],
  'tiny-flow.txt': [5, 14, 17],
  'uml.txt': [4, 11, 11],
};

it('the example named Sequence is drawn as a sequence diagram, and its lines still work as a flow without the header', () => {
  const text = readFileSync(join(dir, 'sequence.txt'), 'utf8');
  const sequence = compile(text);
  expect(sequence.meta.kind).toBe('sequence');
  expect(sequence.diagnostics).toEqual([]);
  const flow = compile(text.replace('diagram: sequence\n', ''));
  expect([flow.nodes.length, flow.edges.length]).toEqual([6, 18]);
});

describe('the shipped example diagrams compile as before', () => {
  it.each(Object.keys(COUNTS_BEFORE_SHAPES))('%s keeps its counts and stays a flow', (name) => {
    const diagram = compile(readFileSync(join(dir, name), 'utf8'));
    const [groups, nodes, edges] = COUNTS_BEFORE_SHAPES[name]!;
    expect([diagram.groups.length, diagram.nodes.length, diagram.edges.length]).toEqual([groups, nodes, edges]);
    expect(diagram.meta.kind).toBe('flow');
    expect(diagram.sequence).toBeUndefined();
    expect(diagram.diagnostics).toEqual([]);
  });
});
