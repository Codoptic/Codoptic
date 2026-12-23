import { it, expect } from 'vitest';
import { compile } from '../compiler';
import { formatDiagram } from '../formatter';

it('keeps source, fields and methods through formatting', () => {
  const src = 'Dog [shape: class, source: "src/dog.ts:4", field: "- name: string", method: "+ bark(): void"]\nStore [shape: cylinder, source: "db.ts"]\nDog > Store [relation: composition]';
  const out = formatDiagram(compile(src));
  const again = compile(out);
  expect(again.nodes.map((n) => [n.shape, n.source, n.fields, n.methods])).toEqual([['class', 'src/dog.ts:4', ['- name: string'], ['+ bark(): void']], ['cylinder', 'db.ts', undefined, undefined]]);
  expect(again.edges[0]?.relation).toBe('composition');
});
