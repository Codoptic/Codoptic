import { describe, expect, it } from 'vitest';
import { checkDiagramDsl } from '../check';
import { compile } from '../compiler';
import { formatDiagram } from '../formatter';
import { lex } from '../lexer';
import { sanitizeDslLabel, sanitizeDslName } from '../sanitize';

const errors = (dsl: string) => compile(dsl).diagnostics.filter((d) => d.severity === 'error');
const label = (value: string) => compile(`A [label: ${value}]`).nodes[0]?.label;

describe('text in a diagram is kept as written', () => {
  it('ends a line at a lone carriage return instead of never returning', () => {
    const d = compile('A\rB\rA > B');
    expect(d.nodes.map((n) => n.name)).toEqual(['A', 'B']);
    expect(d.edges).toHaveLength(1);
    expect(lex('a\r\nb').filter((t) => t.kind === 'NEWLINE')).toHaveLength(2);
  });

  it.each([
    ['"Users, admins"', 'Users, admins'],
    ['"a: b [c] {d} // e > f"', 'a: b [c] {d} // e > f'],
    ['"say \\"hi\\""', 'say "hi"'],
    ["'single, quoted'", 'single, quoted'],
    ['1.50', '1.50'],
    ['007', '007'],
    ['42', '42'],
    ['"true"', 'true'],
  ])('label %s reads as %s', (source, expected) => {
    expect(label(source)).toBe(expected);
    expect(errors(`A [label: ${source}]`)).toEqual([]);
  });

  it('leaves an apostrophe in a name alone', () => {
    expect(compile("User's cart\n'tis fine\n\"Foo\" bar").nodes.map((n) => n.name)).toEqual(["User's cart", "'tis fine", '"Foo" bar']);
  });

  it('keeps commas, colons and arrows in an edge label', () => {
    const d = compile('A\nB\nA > B: reads, writes: 10:30 > later [color: red]');
    expect(d.edges[0]).toMatchObject({ label: 'reads, writes: 10:30 > later', color: 'red' });
    expect(d.diagnostics).toEqual([]);
  });

  it('keeps the lines after an unclosed bracket, and says which one is open', () => {
    const d = compile('A [color: red\nB\nC\nB > C\nD [color: blue]');
    expect(d.nodes.map((n) => n.name)).toEqual(['A', 'B', 'C', 'D']);
    expect(d.edges).toHaveLength(1);
    expect(d.diagnostics.filter((x) => x.severity === 'error')).toMatchObject([{ line: 1, message: expect.stringContaining('Unclosed property list') }]);
  });

  it('keeps a group whose bracket is unclosed', () => {
    const d = compile('G [color: red {\n  A\n}\nB');
    expect(d.groups.map((g) => g.name)).toEqual(['G']);
    expect(d.nodes.map((n) => n.name)).toEqual(['A', 'B']);
  });

  it('still reads a property list over several lines', () => {
    const d = compile('A [\n  color: red,\n  icon: user\n]\nB');
    expect(d.nodes[0]).toMatchObject({ color: 'red', icon: 'user' });
    expect(d.diagnostics).toEqual([]);
  });

  it('reports a shape, direction or style that does not exist', () => {
    const d = compile('G [direction: sideways] {\n  A [shape: banana]\n  B\n}\nA > B [style: wavy]');
    expect(d.nodes[0]?.shape).toBeNull();
    expect(d.diagnostics.map((x) => x.message)).toEqual([
      expect.stringContaining('Unknown direction "sideways"'),
      expect.stringContaining('Unknown shape "banana"'),
      expect.stringContaining('Unknown style "wavy"'),
    ]);
  });

  it('reports unknown properties on nodes and groups', () => {
    expect(compile('G [foo: 1] {\n  A [bar: 2]\n}').diagnostics.map((d) => d.message)).toEqual(['Unknown group property "foo"', 'Unknown node property "bar"']);
  });

  it('stops at very deep nesting without a crash', () => {
    const depth = 9_000;
    const d = compile(`${'G {\n'.repeat(depth)}${'}\n'.repeat(depth)}After`);
    expect(d.diagnostics.some((x) => x.message.includes('nested more than'))).toBe(true);
    expect(d.nodes.map((n) => n.name)).toEqual(['After']);
  });
});

describe('writing a diagram back out', () => {
  it('returns the same diagram for text that holds structure', () => {
    const source = [
      '"Orders: v2 {eu}" [color: red, label: "a, b", note: "line one\\nline \\"two\\" \\\\ end"] {',
      '  "Read > Write" [shape: class, label: "007"]',
      '  B [label: 1.50]',
      '}',
      '"Read > Write" => B: reads, writes [color: blue, style: dashed]',
      'B > "Orders: v2 {eu}": "with [brackets]"',
    ].join('\n');
    const strip = (d: ReturnType<typeof compile>) => ({ groups: d.groups, nodes: d.nodes, edges: d.edges, roots: d.roots, diagnostics: d.diagnostics });
    const first = compile(source);
    expect(first.diagnostics).toEqual([]);
    expect(first.groups[0]?.note).toBe('line one\nline "two" \\ end');
    expect(strip(compile(formatDiagram(first)))).toEqual(strip(first));
  });
});

describe('model text cut to length', () => {
  it('does not end in an arrow the cut made', () => {
    expect(sanitizeDslName(`${'a'.repeat(54)} >b`)).toBe('a'.repeat(54));
    expect(sanitizeDslLabel(`${'a'.repeat(78)} >b`)).toBe('a'.repeat(78));
  });
});

it('the class diagram example passes the check a generated diagram must pass', async () => {
  const { readFileSync } = await import('node:fs');
  expect(checkDiagramDsl(readFileSync('examples/uml.txt', 'utf8')).errors).toEqual([]);
});
