import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { planToDsl } from '../dslCompiler';
import type { DiagramPlan } from '../planner';

const base = (over: Partial<DiagramPlan>): DiagramPlan => ({ title: 'T', groups: [], nodes: [], edges: [], uncertainties: [], omitted: [], ...over });

describe('planToDsl', () => {
  it('cannot be made to inject statements through names, labels or notes', () => {
    const dsl = planToDsl(
      base({
        title: 'Title\nEvil > Node',
        nodes: [
          { name: 'API\nInjected > Victim', color: 'blue', icon: 'server', parent: null },
          { name: 'DB', color: 'green, icon: x]', icon: 'database', parent: null },
        ],
        edges: [{ source: 'API\nInjected > Victim', target: 'DB', kind: 'fwd', label: 'reads\nHacker > DB' }],
        uncertainties: ['line one\nRogue > Edge'],
      }),
    );
    const diagram = compile(dsl);
    expect(diagram.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(diagram.edges).toHaveLength(1);
    const names = diagram.nodes.map((node) => node.label ?? node.id).join('|');
    expect(names).not.toMatch(/Victim|Hacker|Rogue|Evil/);
  });

  it('terminates on groups that contain each other', () => {
    const dsl = planToDsl(
      base({
        groups: [
          { name: 'A', color: 'blue', icon: 'box', children: ['B'], parent: null },
          { name: 'B', color: 'blue', icon: 'box', children: ['A'], parent: 'A' },
        ],
      }),
    );
    expect(dsl.match(/^A /m)).toBeTruthy();
  });
});

describe('needsRepair', () => {
  it('flags diagrams that compile but are too dense for ELK', async () => {
    const { needsRepair } = await import('../repair');
    const clean = compile('A\nB\nA > B');
    expect(needsRepair(clean)).toBe(false);
    const names = Array.from({ length: 14 }, (_, i) => `N${i}`);
    const edges = names.flatMap((a, i) => names.slice(i + 1).map((b) => `${a} > ${b}`));
    expect(edges.length).toBeGreaterThan(80);
    expect(needsRepair(compile([...names, ...edges].join('\n')))).toBe(true);
  });
});
