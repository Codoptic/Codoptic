import { describe, expect, it } from 'vitest';
import { COLOR_NAMES } from '../../../ir/types';
import { DSL_GRAMMAR_SUMMARY, diagramHints } from '../promptBuilder';
import type { DiagramKind } from '../../analysis/classifier';

describe('DSL_GRAMMAR_SUMMARY', () => {
  it('documents every edge operator the compiler accepts', () => {
    for (const op of ['Source > Target', 'Source < Target', 'Source <> Target', 'Source -- Target', 'Source => Target']) {
      expect(DSL_GRAMMAR_SUMMARY).toContain(op);
    }
  });

  it('lists the valid colours from the shared colour registry, not a hand-copied list', () => {
    for (const color of COLOR_NAMES) {
      expect(DSL_GRAMMAR_SUMMARY).toContain(color);
    }
  });

  it('warns against the characters that break names and against "--" used as a comment', () => {
    expect(DSL_GRAMMAR_SUMMARY).toMatch(/MUST NOT contain "\/" \(slash\), "," \(comma\), "\{", or "\}"/);
    expect(DSL_GRAMMAR_SUMMARY).toContain('Use "// text" for all inline comments');
  });

  it('forbids code fences and prose in the model output', () => {
    expect(DSL_GRAMMAR_SUMMARY).toContain('Output ONLY DSL. No code fences.');
  });
});

describe('diagramHints', () => {
  const kinds: DiagramKind[] = ['architecture', 'sequence', 'class', 'data-flow', 'deployment'];

  it.each(kinds)('returns a non-empty hint for the %s diagram kind', (kind) => {
    expect(diagramHints(kind).length).toBeGreaterThan(0);
  });

  it('gives each diagram kind its own hint', () => {
    const hints = new Set(kinds.map((kind) => diagramHints(kind)));
    expect(hints.size).toBe(kinds.length);
  });

  it('tells sequence diagrams to keep participants un-nested', () => {
    expect(diagramHints('sequence')).toContain('no nesting');
  });
});
