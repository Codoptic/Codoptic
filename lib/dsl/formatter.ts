/**
 * DSL formatter: pretty-print a Diagram back to canonical DSL text.
 *
 * Used by:
 *   - Inspector → "rewrite props in source" path
 *   - Agent pipeline → compile DiagramPlan → DSL string
 *
 * NOT used to round-trip user input — user comments and whitespace are
 * preserved by Monaco directly. This is a generator, not a reformatter.
 */

import type { Diagram, IREdge, IRGroup, IRNode } from '../ir/types';
import { slugify } from './slug';

function quote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r\n?|\n/g, '\\n')}"`;
}

const EDGE_WORD = /(^|\s)(?:<>|=>|--|<|>)(?=\s|$)/;

/** A name or property value, in quotes when the DSL would otherwise read part of it as structure. */
export function formatDslText(text: string): string {
  return !text || text !== text.trim() || /[[\]{}:,\r\n]|\/\/|^["']/.test(text) || EDGE_WORD.test(text) ? quote(text) : text;
}

/** An edge label runs to the end of its line, so only what would end it early needs quotes. */
function fmtLabel(text: string): string {
  return text !== text.trim() || /[[\]{}\r\n]|\/\/|^["']/.test(text) ? quote(text) : text;
}

function edgeProps(e: IREdge): string {
  const entries = [e.color ? `color: ${e.color}` : '', e.style ? `style: ${e.style}` : '', e.relation ? `relation: ${e.relation}` : ''].filter(Boolean);
  return entries.length ? ` [${entries.join(', ')}]` : '';
}

function fmtPropValue(v: unknown): string {
  if (typeof v === 'string') return formatDslText(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function nodeProps(n: IRNode): string {
  const entries: Array<[string, unknown]> = [];
  if (n.color) entries.push(['color', n.color]);
  if (n.icon) entries.push(['icon', n.icon]);
  if (n.label) entries.push(['label', n.label]);
  // Keep an id that the name would not give, or overrides keyed by it detach on the next rewrite.
  if (n.id !== slugify(n.name)) entries.push(['id', n.id]);
  if (n.width) entries.push(['width', n.width]);
  if (n.height) entries.push(['height', n.height]);
  if (n.shape) entries.push(['shape', n.shape]);
  if (n.note) entries.push(['note', n.note]);
  if (n.source) entries.push(['source', n.source]);
  for (const field of n.fields ?? []) entries.push(['field', field]);
  for (const method of n.methods ?? []) entries.push(['method', method]);
  if (!entries.length) return '';
  return ` [${entries.map(([k, v]) => `${k}: ${fmtPropValue(v)}`).join(', ')}]`;
}

function groupProps(g: IRGroup): string {
  const entries: Array<[string, unknown]> = [];
  if (g.color) entries.push(['color', g.color]);
  if (g.icon) entries.push(['icon', g.icon]);
  if (g.label) entries.push(['label', g.label]);
  if (g.direction) entries.push(['direction', g.direction]);
  if (g.collapsed) entries.push(['collapsed', true]);
  if (g.padding && g.padding !== 24) entries.push(['padding', g.padding]);
  if (g.note) entries.push(['note', g.note]);
  if (g.id !== slugify(g.name)) entries.push(['id', g.id]);
  if (!entries.length) return '';
  return ` [${entries.map(([k, v]) => `${k}: ${fmtPropValue(v)}`).join(', ')}]`;
}

function edgeOp(e: IREdge): string {
  switch (e.kind) {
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

/** A sequence diagram: its header, participants, then every message, note and frame in the order written. */
function formatSequence(diagram: Diagram): string {
  const seq = diagram.sequence!;
  const nodesById = new Map(diagram.nodes.map((n) => [n.id, n]));
  const name = (id: string) => formatDslText(nodesById.get(id)?.name ?? id);
  const lines: string[] = ['diagram: sequence', ''];
  for (const id of seq.participants) {
    const node = nodesById.get(id);
    if (node) lines.push(`${formatDslText(node.name)}${nodeProps(node)}`);
  }
  lines.push('');
  for (const item of seq.items) {
    if (item.type === 'message') {
      const label = item.label ? `: ${fmtLabel(item.label)}` : '';
      // Written so that the arrow reads the way the message runs (see the compiler's sequencePass).
      const op = item.kind === 'async' ? '=>' : item.kind === 'reply' ? '--' : '>';
      const [src, tgt] = item.kind === 'reply' ? [item.to, item.from] : [item.from, item.to];
      lines.push(`${name(src)} ${op} ${name(tgt)}${label}`);
    } else if (item.type === 'note') {
      const over = item.over.map((id) => name(id)).join(', ');
      const where = item.side === 'over' ? `over ${over}` : `${item.side} of ${over}`;
      lines.push(`note ${where}${item.text ? `: ${fmtLabel(item.text)}` : ''}`);
    } else if (item.type === 'frame-start') {
      lines.push(`${item.keyword}${item.label ? ` ${item.label}` : ''}`);
    } else if (item.type === 'frame-else') {
      lines.push(`else${item.label ? ` ${item.label}` : ''}`);
    } else {
      lines.push('end');
    }
  }
  return lines.join('\n');
}

export function formatDiagram(diagram: Diagram): string {
  if (diagram.sequence) return formatSequence(diagram);
  const lines: string[] = [];
  const nodesById = new Map(diagram.nodes.map((n) => [n.id, n]));
  const groupsById = new Map(diagram.groups.map((g) => [g.id, g]));

  function writeNode(n: IRNode, indent: number) {
    lines.push(`${'  '.repeat(indent)}${formatDslText(n.name)}${nodeProps(n)}`);
  }

  function writeGroup(g: IRGroup, indent: number) {
    const pad = '  '.repeat(indent);
    lines.push(`${pad}${formatDslText(g.name)}${groupProps(g)} {`);
    for (const childId of g.children) {
      const child = groupsById.get(childId);
      if (child) {
        writeGroup(child, indent + 1);
      } else {
        const node = nodesById.get(childId);
        if (node) writeNode(node, indent + 1);
      }
    }
    lines.push(`${pad}}`);
  }

  for (const rootId of diagram.roots) {
    const g = groupsById.get(rootId);
    if (g) {
      writeGroup(g, 0);
    } else {
      const n = nodesById.get(rootId);
      if (n) writeNode(n, 0);
    }
    lines.push('');
  }

  if (diagram.edges.length) {
    lines.push('// ==== Connections ====');
    for (const e of diagram.edges) {
      const src = nodesById.get(e.source)?.name ?? groupsById.get(e.source)?.name ?? e.source;
      const tgt = nodesById.get(e.target)?.name ?? groupsById.get(e.target)?.name ?? e.target;
      const label = e.label ? `: ${fmtLabel(e.label)}` : '';
      lines.push(`${formatDslText(src)} ${edgeOp(e)} ${formatDslText(tgt)}${label}${edgeProps(e)}`);
    }
  }

  return lines.join('\n');
}
