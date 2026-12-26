import { describe, expect, it } from 'vitest';
import { checkDiagramDsl } from '@/lib/dsl/check';
import { compileDiagram, readabilityIssues } from '../tools/diagramTools';
import type { CodeAgentContext } from '../tools/context';

const LIMITS = { maxNodes: 3, maxEdges: 3 };

describe('a diagram drawn for a person', () => {
  it('names too many boxes, boxes linked to nothing and two boxes for one place', () => {
    const issues = readabilityIssues(checkDiagramDsl('A [source: "a.ts:1"]\nB [source: "a.ts:1"]\nC\nD\nA > B: calls'), LIMITS).join('\n');
    expect(issues).toContain('4 boxes; at most 3');
    expect(issues).toContain('Boxes linked to nothing: C, D');
    expect(issues).toContain('A and B stand for the same code (a.ts:1)');
  });
  it('counts a link to a group as a link to its boxes', () => {
    expect(readabilityIssues(checkDiagramDsl('Api {\n  Orders [source: "orders.ts:1"]\n  Users [source: "users.ts:1"]\n}\nBrowser\nBrowser > Api: calls'), LIMITS)).toEqual([]);
  });
  it('asks for the code behind the boxes, and accepts a few without', () => {
    expect(readabilityIssues(checkDiagramDsl('A\nB\nA > B: calls'), LIMITS).join('\n')).toContain('Boxes with no source: A, B');
    expect(readabilityIssues(checkDiagramDsl('A [source: "a.ts:1"]\nB [source: "b.ts:1"]\nStripe\nA > B: calls\nB > Stripe: pays'), LIMITS)).toEqual([]);
  });
  it('is asked to be smaller, but kept in case time runs out; elsewhere the size is allowed', async () => {
    const dsl = 'A > B: x\nB > C: y\nC > D: z';
    const declared = `A\nB\nC\nD\n${dsl}`;
    const ctx = { root: process.cwd(), readableDiagram: LIMITS } as unknown as CodeAgentContext;
    const result = await compileDiagram({ id: '1', name: 'compile_diagram', input: { dsl: declared } }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('4 boxes; at most 3');
    expect(ctx.lastDiagram?.dsl).toBe(declared);
    expect((await compileDiagram({ id: '2', name: 'compile_diagram', input: { dsl: declared } }, { root: process.cwd() } as unknown as CodeAgentContext)).isError).toBe(false);
  });
});
