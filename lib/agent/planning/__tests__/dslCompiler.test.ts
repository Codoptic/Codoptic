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
