/**
 * DiagramPlan → DSL string. Deterministic, programmatic — no LLM.
 */
import type { DiagramPlan } from './planner';
import { sanitizeDslComment, sanitizeDslLabel, sanitizeDslName, sanitizeDslPropValue } from '@/lib/dsl/sanitize';

const nm = (name: string) => sanitizeDslName(name);

function fmtProps(entries: Array<[string, string]>): string {
  const safe = entries.map(([k, v]) => [k, sanitizeDslPropValue(v ?? '')] as const).filter(([, v]) => v);
  if (safe.length === 0) return '';
  return ` [${safe.map(([k, v]) => `${k}: ${v}`).join(', ')}]`;
}

function edgeOp(kind: DiagramPlan['edges'][number]['kind']): string {
  switch (kind) {
    case 'fwd':
      return '>';
    case 'bwd':
      return '<';
    case 'bi':
      return '<>';
    case 'dashed':
      return '--';
    case 'thick':
      return '=>';
  }
}

export function planToDsl(plan: DiagramPlan): string {
  const lines: string[] = [];
  if (plan.title) lines.push(`// ${sanitizeDslComment(plan.title)}`);
  lines.push('');

  const groupsByParent = new Map<string | null, DiagramPlan['groups']>();
  for (const g of plan.groups) {
    const arr = groupsByParent.get(g.parent) ?? [];
    arr.push(g);
    groupsByParent.set(g.parent, arr);
  }

  const nodesByParent = new Map<string | null, DiagramPlan['nodes']>();
  for (const n of plan.nodes) {
    const arr = nodesByParent.get(n.parent) ?? [];
    arr.push(n);
    nodesByParent.set(n.parent, arr);
  }

  const groupByName = new Map(plan.groups.map((group) => [group.name, group]));
  const nodeByName = new Map(plan.nodes.map((node) => [node.name, node]));
  const writtenGroups = new Set<string>();

  function writeGroup(g: DiagramPlan['groups'][number], indent: number) {
    // A plan whose groups contain each other would recurse forever; write each group once.
    if (writtenGroups.has(g.name)) return;
    writtenGroups.add(g.name);
    const pad = '  '.repeat(indent);
    lines.push(
      `${pad}${nm(g.name)}${fmtProps([
        ['color', g.color],
        ['icon', g.icon],
      ])} {`,
    );
    for (const child of g.children) {
      const childGroup = groupByName.get(child);
      if (childGroup) {
        writeGroup(childGroup, indent + 1);
        continue;
      }
      const childNode = nodeByName.get(child);
      if (childNode) {
        lines.push(
          `${'  '.repeat(indent + 1)}${nm(childNode.name)}${fmtProps([
            ['color', childNode.color],
            ['icon', childNode.icon],
          ])}`,
        );
      }
    }
    lines.push(`${pad}}`);
  }

  // Top-level groups
  for (const g of groupsByParent.get(null) ?? []) {
    writeGroup(g, 0);
    lines.push('');
  }

  // Orphan nodes (no parent and not yet emitted)
  const emittedNames = new Set<string>();
  const collectedGroups = new Set<string>();
  function collectEmitted(g: DiagramPlan['groups'][number]) {
    if (collectedGroups.has(g.name)) return;
    collectedGroups.add(g.name);
    for (const child of g.children) emittedNames.add(child);
    const subs = plan.groups.filter((gg) => g.children.includes(gg.name));
    for (const s of subs) collectEmitted(s);
  }
  for (const g of groupsByParent.get(null) ?? []) collectEmitted(g);

  for (const n of nodesByParent.get(null) ?? []) {
    if (emittedNames.has(n.name)) continue;
    lines.push(
      `${nm(n.name)}${fmtProps([
        ['color', n.color],
        ['icon', n.icon],
      ])}`,
    );
  }

  lines.push('');
  lines.push('// ==== Connections ====');
  for (const e of plan.edges) {
    const label = e.label ? sanitizeDslLabel(e.label) : '';
    lines.push(`${nm(e.source)} ${edgeOp(e.kind)} ${nm(e.target)}${label ? `: ${label}` : ''}`);
  }

  if (plan.uncertainties.length || plan.omitted.length) {
    lines.push('');
    lines.push('// ==== Notes ====');
    for (const u of plan.uncertainties) lines.push(`// uncertain: ${sanitizeDslComment(u)}`);
    for (const o of plan.omitted) lines.push(`// omitted: ${sanitizeDslComment(o)}`);
  }

  return lines.join('\n');
}
