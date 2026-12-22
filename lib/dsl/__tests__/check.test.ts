import { describe, expect, it } from 'vitest';
import { checkDiagramDsl, formatDiagramCheck } from '../check';

describe('checkDiagramDsl', () => {
  it('passes a small connected diagram', () => {
    const check = checkDiagramDsl('Web {\n  UI\n}\nAPI\nUI > API: calls');
    expect(check.ok).toBe(true);
    expect(check.stats).toEqual({ groups: 1, nodes: 2, edges: 1, isolatedNodes: 0 });
  });

  it('fails an edge to an undeclared name (the compiler would drop it from the picture)', () => {
    const check = checkDiagramDsl('API\nAPI > Database');
    expect(check.ok).toBe(false);
    expect(check.errors.map((e) => e.message).join()).toMatch(/Unknown edge target "Database"/);
  });

  it('fails a duplicate name (the later declaration silently takes every edge)', () => {
    const check = checkDiagramDsl('A {\n  Worker\n}\nB {\n  Worker\n}\nWorker > A');
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => /Duplicate name "Worker"/.test(e.message) && e.line === 5)).toBe(true);
  });

  it('fails an empty diagram and an overdense one', () => {
    expect(checkDiagramDsl('// nothing').ok).toBe(false);
    const names = Array.from({ length: 12 }, (_, i) => `N${i}`);
    const edges = names.flatMap((a) => names.filter((b) => b !== a).map((b) => `${a} > ${b}`));
    const dense = checkDiagramDsl([...names, ...edges].join('\n'));
    expect(dense.ok).toBe(false);
    expect(dense.errors[0]!.message).toMatch(/132 edges is more than 80/);
  });

  it('warns on isolated nodes and file-path names without failing', () => {
    const check = checkDiagramDsl('src/lexer.ts\nParser\nLone\nsrc/lexer.ts > Parser');
    expect(check.ok).toBe(true);
    const text = formatDiagramCheck(check);
    expect(text).toMatch(/Nodes with no edge: Lone/);
    expect(text).toMatch(/read as file paths: src\/lexer\.ts/);
  });

  it('warns on icons the editor cannot draw and suggests known ones', () => {
    const check = checkDiagramDsl('A [icon: file-image]\nB [icon: server]\nA > B: calls');
    expect(check.ok).toBe(true);
    expect(check.warnings.map((w) => w.message).join('\n')).toMatch(/file-image \(try file/);
    expect(check.warnings.map((w) => w.message).join('\n')).not.toMatch(/server/);
  });
});
