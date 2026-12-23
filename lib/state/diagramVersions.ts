import { compile } from '../dsl/compiler';
import type { Diagram } from '../ir/types';

/**
 * Pure comparison of two diagram versions. Nothing here touches storage or the DOM.
 *
 * Identity: nodes and groups are matched by name (a later declaration with the same name wins, as the compiler binds
 * edges to it). Edges are matched by source, target and kind; when a pair repeats, the Nth edge in A is matched with
 * the Nth in B.
 */

export interface FieldChange {
  field: string;
  before: string;
  after: string;
}

export interface ChangedItem {
  name: string;
  changes: FieldChange[];
}

export interface ElementSummary {
  name: string;
  detail: string;
}

export interface SectionDiff<T> {
  added: T[];
  removed: T[];
  changed: ChangedItem[];
}

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

export interface DiagramComparison {
  nodes: SectionDiff<ElementSummary>;
  groups: SectionDiff<ElementSummary>;
  edges: SectionDiff<ElementSummary>;
  textDiff: DiffLine[];
  /** True when any node, group or edge differs, or the DSL text differs. */
  hasChanges: boolean;
  /** Counts for a summary line, e.g. "2 nodes added". */
  counts: { addedNodes: number; removedNodes: number; changedNodes: number; addedGroups: number; removedGroups: number; changedGroups: number; addedEdges: number; removedEdges: number; changedEdges: number };
}

interface NodeFacts {
  name: string;
  fields: Record<string, string>;
}

const EDGE_ARROW: Record<string, string> = {
  fwd: '→',
  bwd: '←',
  bi: '↔',
  dashed: '⇢',
  thick: '⇒',
};

const NONE = '(none)';

function text(value: string | null | undefined): string {
  return value === null || value === undefined || value === '' ? NONE : value;
}

function nameIndex(diagram: Diagram): Map<string, string> {
  const names = new Map<string, string>();
  for (const g of diagram.groups) names.set(g.id, g.name);
  for (const n of diagram.nodes) names.set(n.id, n.name);
  return names;
}

function summariseNodes(diagram: Diagram): Map<string, NodeFacts> {
  const names = nameIndex(diagram);
  const out = new Map<string, NodeFacts>();
  for (const n of diagram.nodes) {
    out.set(n.name, {
      name: n.name,
      fields: {
        label: text(n.label),
        color: text(n.color),
        icon: text(n.icon),
        shape: text(n.shape),
        note: text(n.note),
        parent: n.parentId ? (names.get(n.parentId) ?? NONE) : NONE,
        fields: n.fields?.length ? n.fields.join('; ') : NONE,
        methods: n.methods?.length ? n.methods.join('; ') : NONE,
      },
    });
  }
  return out;
}

function summariseGroups(diagram: Diagram): Map<string, NodeFacts> {
  const names = nameIndex(diagram);
  const out = new Map<string, NodeFacts>();
  for (const g of diagram.groups) {
    out.set(g.name, {
      name: g.name,
      fields: {
        label: text(g.label),
        color: text(g.color),
        icon: text(g.icon),
        direction: text(g.direction),
        collapsed: g.collapsed ? 'yes' : 'no',
        note: text(g.note),
        parent: g.parentId ? (names.get(g.parentId) ?? NONE) : NONE,
      },
    });
  }
  return out;
}

function edgeDetail(source: string, target: string, kind: string, label: string | null, style: string | null, color: string | null): string {
  const arrow = EDGE_ARROW[kind] ?? kind;
  const base = `${source} ${arrow} ${target}`;
  const extras = [label ? `"${label}"` : null, style ? `style ${style}` : null, color ? `colour ${color}` : null].filter(Boolean);
  return extras.length ? `${base}: ${extras.join(', ')}` : base;
}

function diffFields(before: Record<string, string>, after: Record<string, string>): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const key of Object.keys(before)) {
    if (before[key] !== after[key]) changes.push({ field: key, before: before[key]!, after: after[key] ?? NONE });
  }
  return changes;
}

function compareElements(before: Map<string, NodeFacts>, after: Map<string, NodeFacts>, describeAdded: (f: NodeFacts) => string): SectionDiff<ElementSummary> {
  const added: ElementSummary[] = [];
  const removed: ElementSummary[] = [];
  const changed: ChangedItem[] = [];
  for (const [name, facts] of after) {
    const prior = before.get(name);
    if (!prior) {
      added.push({ name, detail: describeAdded(facts) });
      continue;
    }
    const changes = diffFields(prior.fields, facts.fields);
    if (changes.length) changed.push({ name, changes });
  }
  for (const [name, facts] of before) {
    if (!after.has(name)) removed.push({ name, detail: describeAdded(facts) });
  }
  return { added, removed, changed };
}

function edgeFacts(diagram: Diagram): Map<string, Array<{ detail: string; label: string; style: string; color: string }>> {
  const names = nameIndex(diagram);
  const out = new Map<string, Array<{ detail: string; label: string; style: string; color: string }>>();
  for (const e of diagram.edges) {
    const source = names.get(e.source) ?? e.source;
    const target = names.get(e.target) ?? e.target;
    const key = `${source}\u0000${target}\u0000${e.kind}`;
    const list = out.get(key) ?? [];
    list.push({
      detail: edgeDetail(source, target, e.kind, e.label, e.style, e.color),
      label: text(e.label),
      style: text(e.style),
      color: text(e.color),
    });
    out.set(key, list);
  }
  return out;
}

function compareEdges(beforeDsl: Diagram, afterDsl: Diagram): SectionDiff<ElementSummary> {
  const before = edgeFacts(beforeDsl);
  const after = edgeFacts(afterDsl);
  const added: ElementSummary[] = [];
  const removed: ElementSummary[] = [];
  const changed: ChangedItem[] = [];
  const keys = new Set([...before.keys(), ...after.keys()]);
  for (const key of keys) {
    const a = before.get(key) ?? [];
    const b = after.get(key) ?? [];
    const shared = Math.min(a.length, b.length);
    for (let i = 0; i < shared; i++) {
      const changes = diffFields(
        { label: a[i]!.label, style: a[i]!.style, colour: a[i]!.color },
        { label: b[i]!.label, style: b[i]!.style, colour: b[i]!.color },
      );
      if (changes.length) changed.push({ name: b[i]!.detail, changes });
    }
    for (let i = shared; i < b.length; i++) added.push({ name: b[i]!.detail, detail: b[i]!.detail });
    for (let i = shared; i < a.length; i++) removed.push({ name: a[i]!.detail, detail: a[i]!.detail });
  }
  return { added, removed, changed };
}

/** Line diff by longest common subsequence. Very large inputs fall back to replacing everything. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n?/g, '\n').split('\n');
  const b = after.replace(/\r\n?/g, '\n').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return [...a.map((t) => ({ kind: 'removed' as const, text: t })), ...b.map((t) => ({ kind: 'added' as const, text: t }))];
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      out.push({ kind: 'removed', text: a[i]! });
      i++;
    } else {
      out.push({ kind: 'added', text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ kind: 'removed', text: a[i++]! });
  while (j < m) out.push({ kind: 'added', text: b[j++]! });
  return out;
}

/** Compares two DSL texts. Compiler errors do not stop the comparison; the structure is whatever the compiler reads. */
export function compareDiagramDsl(beforeDsl: string, afterDsl: string): DiagramComparison {
  const beforeDiagram = compile(beforeDsl);
  const afterDiagram = compile(afterDsl);
  const nodes = compareElements(summariseNodes(beforeDiagram), summariseNodes(afterDiagram), (f) => f.fields.label !== NONE ? `${f.name} (${f.fields.label})` : f.name);
  const groups = compareElements(summariseGroups(beforeDiagram), summariseGroups(afterDiagram), (f) => f.fields.label !== NONE ? `${f.name} (${f.fields.label})` : f.name);
  const edges = compareEdges(beforeDiagram, afterDiagram);
  const textDiff = diffLines(beforeDsl, afterDsl);
  const hasChanges = [nodes, groups, edges].some((s) => s.added.length || s.removed.length || s.changed.length) || textDiff.some((l) => l.kind !== 'same');
  return {
    nodes,
    groups,
    edges,
    textDiff,
    hasChanges,
    counts: {
      addedNodes: nodes.added.length,
      removedNodes: nodes.removed.length,
      changedNodes: nodes.changed.length,
      addedGroups: groups.added.length,
      removedGroups: groups.removed.length,
      changedGroups: groups.changed.length,
      addedEdges: edges.added.length,
      removedEdges: edges.removed.length,
      changedEdges: edges.changed.length,
    },
  };
}
