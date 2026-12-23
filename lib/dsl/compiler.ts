/**
 * AST → IR compiler.
 *
 * Responsibilities:
 *   - Slugify names into stable IDs (de-duped by suffix).
 *   - Walk groups recursively, preserving parent/child links.
 *   - Resolve edge endpoints by name; emit `info`-level diagnostics for
 *     missing endpoints rather than failing the whole compile.
 *   - Pull known properties into typed IR fields; preserve unknown props.
 */

import type {
  Diagram,
  Diagnostic,
  IREdge,
  IRGroup,
  IRNode,
  Meta,
  EdgeKind,
  EdgeRelation,
  SequenceItem,
} from '../ir/types';
import { EDGE_RELATIONS, isColorName, NODE_SHAPES } from '../ir/types';
import {
  type Statement,
  type GroupDecl,
  type NodeDecl,
  type EdgeDecl,
  type PropList,
} from './ast';
import { parse } from './parser';

const KNOWN_NODE_PROPS = new Set([
  'color',
  'icon',
  'label',
  'width',
  'height',
  'shape',
  'note',
  'id',
  'source',
  'field',
  'method',
]);

const KNOWN_GROUP_PROPS = new Set([
  'color',
  'icon',
  'label',
  'direction',
  'collapsed',
  'padding',
  'note',
  'id',
]);

const KNOWN_EDGE_PROPS = new Set(['color', 'style', 'label', 'relation']);

/** The shape names the DSL accepts; `rectangle` is read as `rect`. */
const SHAPE_WORDS = [...NODE_SHAPES, 'rectangle'] as const;

interface Ctx {
  groups: IRGroup[];
  nodes: IRNode[];
  edges: IREdge[];
  diagnostics: Diagnostic[];
  byName: Map<string, string>; // name → id
  byId: Set<string>;
  edgeCounter: number;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/\|/g, '-')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function ensureUniqueId(ctx: Ctx, base: string): string {
  let candidate = base || 'node';
  let i = 2;
  while (ctx.byId.has(candidate)) {
    candidate = `${base}-${i}`;
    i++;
  }
  ctx.byId.add(candidate);
  return candidate;
}

function propMap(props: PropList | null): Map<string, string | number | boolean> {
  const m = new Map<string, string | number | boolean>();
  if (!props) return m;
  for (const e of props.entries) m.set(e.key, e.value);
  return m;
}

function asString(v: string | number | boolean | undefined): string | null {
  if (v === undefined || v === null) return null;
  return String(v);
}

function asNumber(v: string | number | boolean | undefined): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return v;
  const n = typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

const DIRECTIONS = ['DOWN', 'RIGHT', 'UP', 'LEFT'] as const;
const EDGE_STYLES = ['solid', 'dashed', 'thick'] as const;

/** A property that takes one of a few values. Another value is reported and left out, not passed on for the canvas to ignore. */
function oneOf<T extends string>(ctx: Ctx, props: PropList | null, key: string, allowed: readonly T[], normalise = (value: string) => value.toLowerCase()): T | null {
  const entry = props?.entries.filter((item) => item.key === key).at(-1);
  if (!entry) return null;
  const value = normalise(String(entry.value));
  const match = allowed.find((item) => item === value);
  if (match) return match;
  ctx.diagnostics.push({
    message: `Unknown ${key} "${entry.value}": use ${allowed.join(', ')}`,
    line: entry.span.line,
    column: entry.span.col,
    length: entry.span.length,
    severity: 'warning',
  });
  return null;
}

function compileGroup(decl: GroupDecl, parentId: string | null, ctx: Ctx): IRGroup {
  const id = decl.props?.entries.find((e) => e.key === 'id')?.value;
  const baseId = id ? slugify(String(id)) : slugify(decl.name);
  const gid = ensureUniqueId(ctx, baseId);
  noteDuplicateName(ctx, decl.name, decl.nameSpan);
  ctx.byName.set(decl.name, gid);

  const p = propMap(decl.props);
  const color = p.get('color');
  if (color !== undefined && !isColorName(color)) {
    ctx.diagnostics.push({
      message: `Unknown color "${color}" on group "${decl.name}"`,
      line: decl.nameSpan.line,
      column: decl.nameSpan.col,
      length: decl.nameSpan.length,
      severity: 'warning',
    });
  }

  const group: IRGroup = {
    id: gid,
    name: decl.name,
    parentId,
    color: isColorName(color) ? color : null,
    icon: asString(p.get('icon')),
    label: asString(p.get('label')),
    collapsed: p.get('collapsed') === true || p.get('collapsed') === 'true',
    direction: oneOf(ctx, decl.props, 'direction', DIRECTIONS, (value) => value.toUpperCase()),
    padding: asNumber(p.get('padding')) ?? 24,
    children: [],
    note: asString(p.get('note')),
  };
  ctx.groups.push(group);

  // Warn about unknown props (keep parsing)
  if (decl.props) {
    for (const entry of decl.props.entries) {
      if (!KNOWN_GROUP_PROPS.has(entry.key)) {
        ctx.diagnostics.push({
          message: `Unknown group property "${entry.key}"`,
          line: entry.span.line,
          column: entry.span.col,
          length: entry.span.length,
          severity: 'info',
        });
      }
    }
  }

  return group;
}

function compileNode(decl: NodeDecl, parentId: string | null, ctx: Ctx): IRNode {
  const p = propMap(decl.props);
  const explicitId = p.get('id');
  const baseId = explicitId ? slugify(String(explicitId)) : slugify(decl.name);
  const nid = ensureUniqueId(ctx, baseId);
  noteDuplicateName(ctx, decl.name, decl.nameSpan);
  ctx.byName.set(decl.name, nid);

  const color = p.get('color');
  if (color !== undefined && !isColorName(color)) {
    ctx.diagnostics.push({
      message: `Unknown color "${color}" on node "${decl.name}"`,
      line: decl.nameSpan.line,
      column: decl.nameSpan.col,
      length: decl.nameSpan.length,
      severity: 'warning',
    });
  }

  const shapeWord = oneOf(ctx, decl.props, 'shape', SHAPE_WORDS);
  const fields = memberList(decl.props, 'field');
  const methods = memberList(decl.props, 'method');
  const node: IRNode = {
    id: nid,
    name: decl.name,
    parentId,
    color: isColorName(color) ? color : null,
    icon: asString(p.get('icon')),
    label: asString(p.get('label')),
    width: asNumber(p.get('width')),
    height: asNumber(p.get('height')),
    shape: shapeWord === 'rectangle' ? 'rect' : shapeWord,
    note: asString(p.get('note')),
    source: asString(p.get('source')),
  };
  // A class box lists its members in order; `field:` and `method:` may repeat.
  if (fields.length) node.fields = fields;
  if (methods.length) node.methods = methods;
  ctx.nodes.push(node);

  if (decl.props) {
    for (const entry of decl.props.entries) {
      if (!KNOWN_NODE_PROPS.has(entry.key)) {
        ctx.diagnostics.push({
          message: `Unknown node property "${entry.key}"`,
          line: entry.span.line,
          column: entry.span.col,
          length: entry.span.length,
          severity: 'info',
        });
      }
    }
  }

  return node;
}

function edgeKind(op: EdgeDecl['op']): EdgeKind {
  switch (op) {
    case '>':
      return 'fwd';
    case '<':
      return 'bwd';
    case '<>':
      return 'bi';
    case '--':
      return 'dashed';
    case '=>':
      return 'thick';
  }
}

/** Every `field:` or `method:` value on a node, in the order written. */
function memberList(props: PropList | null, key: string): string[] {
  if (!props) return [];
  return props.entries.filter((entry) => entry.key === key).map((entry) => String(entry.value));
}

/** Compiles one edge. Returns the IR edge, or null when an endpoint is unknown (a diagnostic says which). */
function compileEdge(decl: EdgeDecl, ctx: Ctx): IREdge | null {
  const sid = ctx.byName.get(decl.source);
  const tid = ctx.byName.get(decl.target);

  if (!sid) {
    ctx.diagnostics.push({
      message: `Unknown edge source "${decl.source}"`,
      line: decl.sourceSpan.line,
      column: decl.sourceSpan.col,
      length: decl.sourceSpan.length,
      severity: 'warning',
    });
  }
  if (!tid) {
    ctx.diagnostics.push({
      message: `Unknown edge target "${decl.target}"`,
      line: decl.targetSpan.line,
      column: decl.targetSpan.col,
      length: decl.targetSpan.length,
      severity: 'warning',
    });
  }
  if (!sid || !tid) return null;

  const p = propMap(decl.props);
  const color = p.get('color');
  if (color !== undefined && !isColorName(color)) {
    ctx.diagnostics.push({
      message: `Unknown edge color "${color}"`,
      line: decl.opSpan.line,
      column: decl.opSpan.col,
      length: decl.opSpan.length,
      severity: 'warning',
    });
  }

  ctx.edgeCounter++;
  const relation = oneOf<EdgeRelation>(ctx, decl.props, 'relation', EDGE_RELATIONS);
  const edge: IREdge = {
    id: `e${ctx.edgeCounter}`,
    source: sid,
    target: tid,
    kind: edgeKind(decl.op),
    label: decl.label ?? asString(p.get('label')) ?? null,
    color: isColorName(color) ? color : null,
    style: oneOf(ctx, decl.props, 'style', EDGE_STYLES),
    ...(relation ? { relation } : {}),
  };
  ctx.edges.push(edge);

  if (decl.props) {
    for (const entry of decl.props.entries) {
      if (!KNOWN_EDGE_PROPS.has(entry.key)) {
        ctx.diagnostics.push({
          message: `Unknown edge property "${entry.key}"`,
          line: entry.span.line,
          column: entry.span.col,
          length: entry.span.length,
          severity: 'info',
        });
      }
    }
  }
  return edge;
}

/** A second declaration with the same name rebinds every edge to it; say so instead of losing the first silently. */
function noteDuplicateName(ctx: Ctx, name: string, span: { line: number; col: number; length: number }): void {
  if (!ctx.byName.has(name)) return;
  ctx.diagnostics.push({
    message: `Duplicate name "${name}": edges will attach to this later declaration only. Give each node and group a unique name.`,
    line: span.line,
    column: span.col,
    length: span.length,
    severity: 'warning',
  });
}

export function compile(source: string, sourceText?: string): Diagram {
  const { program, diagnostics: parseDiags } = parse(source);
  let sequenceModel: Diagram['sequence'];
  const ctx: Ctx = {
    groups: [],
    nodes: [],
    edges: [],
    diagnostics: [...parseDiags],
    byName: new Map(),
    byId: new Set(),
    edgeCounter: 0,
  };

  // Declarations first, in source order, so an edge can name something declared after it.
  function declPass(stmts: Statement[], parentId: string | null, parentGroup: IRGroup | null) {
    for (const stmt of stmts) {
      if (stmt.type === 'group') {
        const group = compileGroup(stmt, parentId, ctx);
        parentGroup?.children.push(group.id);
        declPass(stmt.body, group.id, group);
      } else if (stmt.type === 'node') {
        const node = compileNode(stmt, parentId, ctx);
        parentGroup?.children.push(node.id);
      }
    }
  }
  declPass(program.statements, null, null);

  function edgePass(stmts: Statement[]) {
    for (const stmt of stmts) {
      if (stmt.type === 'edge') {
        compileEdge(stmt, ctx);
      } else if (stmt.type === 'group') {
        edgePass(stmt.body);
      }
    }
  }

  const sequenceMode = program.kind === 'sequence';
  if (sequenceMode) {
    const items: SequenceItem[] = [];
    sequencePass(program.statements, ctx, items);
    if (ctx.groups.length) {
      ctx.diagnostics.push({
        message: 'Groups are not drawn in a sequence diagram: its participants are drawn in the order declared.',
        line: 1,
        column: 1,
        severity: 'info',
      });
    }
    sequenceModel = { participants: ctx.nodes.map((n) => n.id), items };
  } else {
    edgePass(program.statements);
  }

  // Compute roots: things with no parent
  const roots: string[] = [];
  for (const g of ctx.groups) if (!g.parentId) roots.push(g.id);
  for (const n of ctx.nodes) if (!n.parentId) roots.push(n.id);

  const meta: Meta = {
    kind: sequenceMode ? 'sequence' : 'flow',
    source: sourceText ?? source,
    generatedAt: Date.now(),
  };

  return {
    meta,
    groups: ctx.groups,
    nodes: ctx.nodes,
    edges: ctx.edges,
    roots,
    diagnostics: ctx.diagnostics,
    ...(sequenceModel ? { sequence: sequenceModel } : {}),
  };
}

/**
 * The messages, notes and frames of a sequence diagram, in the order they are written. A message's arrow is read from
 * its operator: `>` a call from left to right, `<` a call from right to left, `=>` an async message, `--` a reply back
 * to the left-hand participant, and a message to itself is a self-call.
 */
function sequencePass(stmts: Statement[], ctx: Ctx, items: SequenceItem[]): void {
  for (const stmt of stmts) {
    if (stmt.type === 'group') {
      sequencePass(stmt.body, ctx, items);
    } else if (stmt.type === 'edge') {
      const edge = compileEdge(stmt, ctx);
      if (!edge) continue;
      const reversed = stmt.op === '<' || stmt.op === '--';
      const from = reversed ? edge.target : edge.source;
      const to = reversed ? edge.source : edge.target;
      const kind = from === to ? 'self' : stmt.op === '=>' ? 'async' : stmt.op === '--' ? 'reply' : 'sync';
      items.push({ type: 'message', edgeId: edge.id, from, to, kind, label: edge.label });
    } else if (stmt.type === 'note') {
      const over: string[] = [];
      stmt.over.forEach((name, index) => {
        const id = ctx.byName.get(name);
        if (id) {
          over.push(id);
          return;
        }
        const span = stmt.overSpans[index] ?? stmt.span;
        ctx.diagnostics.push({
          message: `Unknown participant "${name}" in note: declare it as a node first`,
          line: span.line,
          column: span.col,
          length: span.length,
          severity: 'warning',
        });
      });
      if (over.length) items.push({ type: 'note', over, side: stmt.side, text: stmt.text ?? '' });
    } else if (stmt.type === 'frame') {
      items.push({ type: 'frame-start', keyword: stmt.keyword, label: stmt.label });
    } else if (stmt.type === 'else') {
      items.push({ type: 'frame-else', label: stmt.label });
    } else if (stmt.type === 'end') {
      items.push({ type: 'frame-end' });
    }
  }
}
