import { describe, expect, it } from 'vitest';
import { compile } from '../compiler';
import { formatDiagram } from '../formatter';
import { checkDiagramDsl } from '../check';
import { NODE_SHAPES } from '../../ir/types';

describe('node shapes', () => {
  it.each([...NODE_SHAPES])('accepts shape %s with no diagnostic', (shape) => {
    const diagram = compile(`Thing [shape: ${shape}]`);
    expect(diagram.diagnostics).toEqual([]);
    expect(diagram.nodes[0]!.shape).toBe(shape);
  });

  it('reads rectangle as rect and leaves the default unset', () => {
    expect(compile('Box [shape: rectangle]').nodes[0]!.shape).toBe('rect');
    expect(compile('Box').nodes[0]!.shape).toBeNull();
  });

  it('reports an unknown shape with the valid shapes named, and the check fails on it', () => {
    const diagram = compile('Box [shape: hexagonal]');
    const warning = diagram.diagnostics.find((d) => d.message.startsWith('Unknown shape'));
    expect(warning?.message).toContain('cylinder');
    expect(warning?.message).toContain('diamond');
    expect(diagram.nodes[0]!.shape).toBeNull();
    const check = checkDiagramDsl('Box [shape: hexagonal]\nOther\nBox > Other');
    expect(check.ok).toBe(false);
    expect(check.errors.map((e) => e.message).join(' ')).toContain('Unknown shape');
  });

  it('keeps the existing class and participant values', () => {
    const diagram = compile('A [shape: class]\nB [shape: participant]');
    expect(diagram.diagnostics).toEqual([]);
    expect(diagram.nodes.map((n) => n.shape)).toEqual(['class', 'participant']);
  });
});

describe('class boxes and UML relations', () => {
  it('keeps fields and methods in order, repeated keys included', () => {
    const diagram = compile(
      'Dog [shape: class, field: "- name: string", method: "+ bark(): void", field: "# age: int"]',
    );
    expect(diagram.diagnostics).toEqual([]);
    expect(diagram.nodes[0]!.fields).toEqual(['- name: string', '# age: int']);
    expect(diagram.nodes[0]!.methods).toEqual(['+ bark(): void']);
  });

  it('leaves fields and methods out when a class has none', () => {
    const node = compile('Dog [shape: class]').nodes[0]!;
    expect(node.fields).toBeUndefined();
    expect(node.methods).toBeUndefined();
  });

  it.each(['inheritance', 'implementation', 'composition', 'aggregation', 'dependency'])('reads relation %s on an edge', (relation) => {
    const diagram = compile(`A [shape: class]\nB [shape: class]\nA > B [relation: ${relation}]`);
    expect(diagram.diagnostics).toEqual([]);
    expect(diagram.edges[0]!.relation).toBe(relation);
  });

  it('warns on an unknown relation and draws the edge as before', () => {
    const diagram = compile('A\nB\nA > B [relation: friendship]');
    expect(diagram.diagnostics.some((d) => d.message.startsWith('Unknown relation'))).toBe(true);
    expect(diagram.edges[0]!.relation).toBeUndefined();
  });

  it('formats class members and relations back to the same meaning', () => {
    const source =
      'Dog [shape: class, field: "- name: string", method: "+ bark(): void"]\nAnimal [shape: class]\nDog > Animal [relation: inheritance]';
    const again = compile(formatDiagram(compile(source)));
    expect(again.nodes[0]!.fields).toEqual(['- name: string']);
    expect(again.nodes[0]!.methods).toEqual(['+ bark(): void']);
    expect(again.edges[0]!.relation).toBe('inheritance');
  });
});

describe('sequence diagrams', () => {
  const source = `diagram: sequence
User [icon: user]
API [icon: server]
DB [icon: table]
User > API: GET /me
API > DB: select
API -- DB: row
API => DB: audit
User < API: poll
API > API: check
note over API: checks token
note left of User: starts here
note over User, DB: spans
alt cache miss
  API > DB: fetch
else
  API -- User: cached
end
loop every 5s
  User > API: ping
end
`;

  it('is a sequence diagram with participants in declaration order', () => {
    const diagram = compile(source);
    expect(diagram.meta.kind).toBe('sequence');
    expect(diagram.sequence!.participants).toEqual(['user', 'api', 'db']);
    expect(diagram.diagnostics).toEqual([]);
  });

  it('keeps messages in the order written, with the operator setting the kind and direction', () => {
    const messages = compile(source).sequence!.items.filter((i) => i.type === 'message');
    expect(
      messages.map((m) => (m.type === 'message' ? [m.kind, m.from, m.to] : [])),
    ).toEqual([
      ['sync', 'user', 'api'],
      ['sync', 'api', 'db'],
      ['reply', 'db', 'api'],
      ['async', 'api', 'db'],
      ['sync', 'api', 'user'],
      ['self', 'api', 'api'],
      ['sync', 'api', 'db'],
      ['reply', 'user', 'api'],
      ['sync', 'user', 'api'],
    ]);
  });

  it('reads notes and frames in order, including else and end', () => {
    const items = compile(source).sequence!.items;
    expect(items.map((i) => i.type).slice(6)).toEqual([
      'note',
      'note',
      'note',
      'frame-start',
      'message',
      'frame-else',
      'message',
      'frame-end',
      'frame-start',
      'message',
      'frame-end',
    ]);
    expect(items.find((i) => i.type === 'frame-start')).toEqual({ type: 'frame-start', keyword: 'alt', label: 'cache miss' });
    expect(items.find((i) => i.type === 'note' && i.side === 'left')).toMatchObject({ type: 'note', over: ['user'], text: 'starts here' });
  });

  it('warns on a note about an undeclared participant, and the check fails on it', () => {
    const diagram = compile('diagram: sequence\nA\nnote over Ghost: hi');
    expect(diagram.diagnostics.some((d) => d.message.startsWith('Unknown participant "Ghost"'))).toBe(true);
    expect(checkDiagramDsl('diagram: sequence\nA\nnote over Ghost: hi').ok).toBe(false);
  });

  it('warns on a bidirectional message, which a sequence cannot draw', () => {
    const diagram = compile('diagram: sequence\nA\nB\nA <> B: both');
    expect(diagram.diagnostics.some((d) => d.severity === 'warning' && d.message.includes('one direction'))).toBe(true);
  });

  it('reads a participant called Loop as a declaration when it has properties', () => {
    const diagram = compile('diagram: sequence\nLoop [icon: repeat]\nA\nLoop > A: go');
    expect(diagram.nodes.map((n) => n.name)).toEqual(['Loop', 'A']);
    expect(diagram.sequence!.items[0]).toMatchObject({ type: 'message', from: 'loop', to: 'a' });
  });

  it('leaves the words note, alt and end as plain names outside sequence mode', () => {
    const diagram = compile('note [icon: x]\nalt [icon: y]\nnote > alt: link');
    expect(diagram.meta.kind).toBe('flow');
    expect(diagram.sequence).toBeUndefined();
    expect(diagram.nodes.map((n) => n.name)).toEqual(['note', 'alt']);
  });

  it('round-trips through the formatter with the same messages, notes and frames', () => {
    const first = compile(source);
    const second = compile(formatDiagram(first));
    expect(second.meta.kind).toBe('sequence');
    const labels = (d: typeof first) =>
      d.sequence!.items.map((i) => (i.type === 'message' ? `${i.kind}:${i.from}>${i.to}:${i.label}` : i.type));
    expect(labels(second)).toEqual(labels(first));
  });
});
