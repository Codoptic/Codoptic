import { expect, it } from 'vitest';
import { compile } from '../compiler';
import { rewriteDeclProp } from '../rewrite';

it.each([
  ['A', 'color', 'red', 'A [color: red]'],
  ['A {\n}', 'color', 'red', 'A [color: red] {\n}'],
  ['A [icon: user]', 'color', 'red', 'A [icon: user, color: red]'],
  ['A [color: blue, icon: user] // note', 'color', 'red', 'A [color: red, icon: user] // note'],
  ['A [label: "a, color: b", icon: user]', 'icon', 'box', 'A [label: "a, color: b", icon: box]'],
  ['A', 'label', 'Users, admins', 'A [label: "Users, admins"]'],
  ['A [\n  color: blue,\n  icon: user\n]', 'color', 'red', 'A [\n  color: red,\n  icon: user\n]'],
  ['A [color: blue]', 'color', '', 'A'],
  ['A [color: blue, icon: user]', 'color', '', 'A [icon: user]'],
  ['A [color: blue, icon: user]', 'icon', '', 'A [color: blue]'],
  ['A []', 'icon', 'user', 'A [icon: user]'],
  ['A > B\nB [note: A]\nA', 'icon', 'user', 'A > B\nB [note: A]\nA [icon: user]'],
  ['AB\nG { A }', 'icon', 'user', 'AB\nG { A [icon: user] }'],
  ['A [color: red', 'icon', 'user', 'A [color: red'],
])('%j with %s=%j becomes %j', (source, key, value, expected) => {
  expect(rewriteDeclProp(source, 'A', key, value)).toBe(expected);
});

it('finds a quoted name, and what it writes reads back', () => {
  const text = 'say "a, b" [c] {d}: \\ // e > f';
  const next = rewriteDeclProp('"x: y"', 'x: y', 'label', text);
  expect(compile(next).nodes[0]).toMatchObject({ name: 'x: y', label: text });
  expect(compile(next).diagnostics).toEqual([]);
});
