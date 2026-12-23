import { describe, it, expect } from 'vitest';
import { compareDiagramDsl, diffLines } from '../diagramVersions';

const BASE = [
  'Gateway [label: "API gateway"]',
  'Auth',
  'Store [label: "Orders, store"]',
  'Gateway > Auth',
  'Auth > Store: "reads"',
].join('\n');

describe('compareDiagramDsl: nodes', () => {
  it('reports no change for identical text', () => {
    const result = compareDiagramDsl(BASE, BASE);
    expect(result.hasChanges).toBe(false);
    expect(result.textDiff.every((l) => l.kind === 'same')).toBe(true);
  });

  it('reports added and removed nodes by name', () => {
    const after = `${BASE}\nCache\n`;
    const result = compareDiagramDsl(BASE, after);
    expect(result.nodes.added.map((n) => n.name)).toEqual(['Cache']);
    const removed = compareDiagramDsl(after, BASE);
    expect(removed.nodes.removed.map((n) => n.name)).toEqual(['Cache']);
    expect(result.counts.addedNodes).toBe(1);
  });

  it('reports a changed label, colour or shape on a node with the field and both values', () => {
    const after = BASE.replace('label: "API gateway"', 'label: "Edge gateway", color: blue');
    const result = compareDiagramDsl(BASE, after);
    expect(result.nodes.changed).toHaveLength(1);
    const change = result.nodes.changed[0]!;
    expect(change.name).toBe('Gateway');
    expect(change.changes).toEqual(
      expect.arrayContaining([
        { field: 'label', before: 'API gateway', after: 'Edge gateway' },
        { field: 'color', before: '(none)', after: 'blue' },
      ]),
    );
  });

  it('handles unicode and quoted labels with commas', () => {
    const before = 'Users [label: "Users, admins"]\n';
    const after = 'Users [label: "Users, admins, 日本語"]\n';
    const result = compareDiagramDsl(before, after);
    expect(result.nodes.changed[0]?.changes[0]).toEqual({ field: 'label', before: 'Users, admins', after: 'Users, admins, 日本語' });
  });
});

describe('compareDiagramDsl: groups', () => {
  it('reports a group that moved to another parent as changed', () => {
    const before = 'Edge {\n  Gateway\n}\nBack {\n}\n';
    const after = 'Edge {\n}\nBack {\n  Gateway\n}\n';
    const result = compareDiagramDsl(before, after);
    expect(result.nodes.changed.map((c) => c.name)).toEqual(['Gateway']);
    expect(result.nodes.changed[0]?.changes).toEqual([{ field: 'parent', before: 'Edge', after: 'Back' }]);
  });

  it('reports added and removed groups', () => {
    const result = compareDiagramDsl('A\n', 'A\nZone [label: "Zone"] {\n}\n');
    expect(result.groups.added.map((g) => g.name)).toEqual(['Zone']);
    expect(result.counts.addedGroups).toBe(1);
  });
});

describe('compareDiagramDsl: edges', () => {
  it('reports added and removed edges', () => {
    const after = `${BASE}\nStore > Gateway\n`;
    const result = compareDiagramDsl(BASE, after);
    expect(result.edges.added.map((e) => e.detail)).toEqual(['Store → Gateway']);
    expect(compareDiagramDsl(after, BASE).edges.removed.map((e) => e.detail)).toEqual(['Store → Gateway']);
  });

  it('reports a label change on an edge as changed, not as an add and a remove', () => {
    const after = BASE.replace('"reads"', '"writes"');
    const result = compareDiagramDsl(BASE, after);
    expect(result.edges.added).toHaveLength(0);
    expect(result.edges.removed).toHaveLength(0);
    expect(result.edges.changed[0]?.changes).toEqual([{ field: 'label', before: 'reads', after: 'writes' }]);
  });

  it('pairs repeated edges in order, so a third one counts as added', () => {
    const before = 'A\nB\nA > B\n';
    const after = 'A\nB\nA > B\nA > B\n';
    const result = compareDiagramDsl(before, after);
    expect(result.edges.added).toHaveLength(1);
    expect(result.edges.changed).toHaveLength(0);
  });
});

describe('compareDiagramDsl: text diff', () => {
  it('lists the lines that differ, in order', () => {
    const after = BASE.replace('Auth\n', 'Auth [label: "Identity"]\n');
    const result = compareDiagramDsl(BASE, after);
    const changed = result.textDiff.filter((l) => l.kind !== 'same');
    expect(changed).toEqual([
      { kind: 'removed', text: 'Auth' },
      { kind: 'added', text: 'Auth [label: "Identity"]' },
    ]);
  });

  it('treats CRLF and LF text as the same lines', () => {
    expect(compareDiagramDsl('A > B\r\nB > C\r\n', 'A > B\nB > C\n').hasChanges).toBe(false);
  });

  it('compares an empty text with a non-empty one without failing', () => {
    const result = compareDiagramDsl('', BASE);
    expect(result.hasChanges).toBe(true);
    expect(result.nodes.added.length).toBeGreaterThan(0);
  });
});

describe('diffLines', () => {
  it('matches the longest common subsequence', () => {
    const out = diffLines('a\nb\nc\nd', 'a\nx\nc\nd');
    expect(out).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'c' },
      { kind: 'same', text: 'd' },
    ]);
  });

  it('keeps every line when nothing matches', () => {
    expect(diffLines('p', 'q')).toEqual([
      { kind: 'removed', text: 'p' },
      { kind: 'added', text: 'q' },
    ]);
  });

  it('falls back to a full replace for very large inputs', () => {
    const many = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
    const other = Array.from({ length: 3000 }, (_, i) => `other ${i}`).join('\n');
    const out = diffLines(many, other);
    expect(out).toHaveLength(6000);
    expect(out.every((l) => l.kind !== 'same')).toBe(true);
  });
});
