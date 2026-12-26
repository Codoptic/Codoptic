/**
 * The checks a generated diagram must pass before anyone sees it. The compiler keeps going past problems so the editor
 * can show partial work; a generated diagram may not: an edge to an undeclared name is dropped from the picture, a
 * duplicate name rebinds edges, and an overdense graph lays out as a hairball. Each of those is an error here, with the
 * line, so an agent can fix the source rather than ship a diagram that silently lost part of the system.
 */
import { compile } from './compiler';
import type { Diagram } from '@/lib/ir/types';
import { knownIconNames } from '@/lib/icons/registry';

/** Above these the layout engine cannot keep a diagram readable (same limits as lib/layout/constants.ts). */
export const DIAGRAM_MAX_EDGES = 80;
export const DIAGRAM_MAX_ELEMENTS = 150;

export interface DiagramIssue {
  line: number;
  message: string;
}

export interface DiagramCheck {
  ok: boolean;
  stats: { groups: number; nodes: number; edges: number; isolatedNodes: number };
  errors: DiagramIssue[];
  warnings: DiagramIssue[];
  diagram: Diagram;
}

/** Problems that would drop or misdraw part of the system: an unknown shape is drawn as a box, so it is an error too. */
const DATA_LOSS = /^(Unknown edge (source|target)|Duplicate name|Unknown shape|Unknown participant)/;
// A file path: backslashes, a leading ./ or ~/, two or more slashes, or a source file extension. One slash alone (CI/CD, TCP/IP) is a name.
const PATH_LIKE = /\\|^(?:\.{1,2}|~)?\/|\/.*\/|\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|php|cs|kt|swift)$/i;

/** The size limits as errors on line 1. The editor shows the same ones, so what it marks matches what a check refuses. */
export function limitIssues(diagram: Diagram, limits: { maxEdges?: number; maxElements?: number } = {}): DiagramIssue[] {
  const maxEdges = limits.maxEdges ?? DIAGRAM_MAX_EDGES;
  const maxElements = limits.maxElements ?? DIAGRAM_MAX_ELEMENTS;
  const issues: DiagramIssue[] = [];
  const elements = diagram.nodes.length + diagram.groups.length;
  if (diagram.edges.length > maxEdges)
    issues.push({ line: 1, message: `${diagram.edges.length} edges is more than ${maxEdges}: merge parallel edges, or split the view into layers.` });
  if (elements > maxElements)
    issues.push({ line: 1, message: `${elements} nodes and groups is more than ${maxElements}: group detail into fewer, larger components.` });
  return issues;
}

export function checkDiagramDsl(dsl: string, limits: { maxEdges?: number; maxElements?: number } = {}): DiagramCheck {
  const maxEdges = limits.maxEdges ?? DIAGRAM_MAX_EDGES;
  const maxElements = limits.maxElements ?? DIAGRAM_MAX_ELEMENTS;
  const diagram = compile(dsl);
  const errors: DiagramIssue[] = [];
  const warnings: DiagramIssue[] = [];
  for (const d of diagram.diagnostics) {
    if (d.severity === 'error' || DATA_LOSS.test(d.message)) errors.push({ line: d.line, message: d.message });
    else if (d.severity === 'warning') warnings.push({ line: d.line, message: d.message });
  }
  const elements = diagram.nodes.length + diagram.groups.length;
  if (elements === 0) errors.push({ line: 1, message: 'The diagram declares no nodes or groups.' });
  errors.push(...limitIssues(diagram, { maxEdges, maxElements }));
  const connected = new Set<string>();
  for (const e of diagram.edges) {
    connected.add(e.source);
    connected.add(e.target);
  }
  const lineOf = declarationLines(dsl);
  const isolated = diagram.edges.length ? diagram.nodes.filter((n) => !connected.has(n.id)) : [];
  if (isolated.length)
    warnings.push({ line: lineOf(isolated[0]!.name), message: `Nodes with no edge: ${isolated.slice(0, 10).map((n) => n.name).join(', ')}${isolated.length > 10 ? ', …' : ''}. Connect them or drop them.` });
  const pathNames = [...diagram.nodes, ...diagram.groups].filter((item) => !item.label && PATH_LIKE.test(item.name));
  if (pathNames.length)
    warnings.push({ line: lineOf(pathNames[0]!.name), message: `Names that read as file paths: ${pathNames.slice(0, 6).map((n) => n.name).join(', ')}. Name components by what they do; put the path in a note.` });
  const known = new Set(knownIconNames());
  const unknownIcons = [...new Set([...diagram.nodes, ...diagram.groups].map((item) => item.icon).filter((icon): icon is string => Boolean(icon) && !known.has(icon!)))];
  if (unknownIcons.length)
    warnings.push({
      line: lineOf([...diagram.nodes, ...diagram.groups].find((item) => item.icon === unknownIcons[0])!.name),
      message: `Icons the editor cannot draw (shown as a plain shape): ${unknownIcons
        .slice(0, 8)
        .map((icon) => {
          const near = nearestIcons(icon, known);
          return near.length ? `${icon} (try ${near.join(' or ')})` : icon;
        })
        .join(', ')}.`,
    });
  return {
    ok: errors.length === 0,
    stats: { groups: diagram.groups.length, nodes: diagram.nodes.length, edges: diagram.edges.length, isolatedNodes: isolated.length },
    errors,
    warnings,
    diagram,
  };
}

/** The line a node or group is declared on, for a warning about it: the first one that starts with its name. Line 1 when it is not found. */
function declarationLines(dsl: string): (name: string) => number {
  const lines = dsl.split('\n').map((line) => line.trim().replace(/^group\s+/i, '').replace(/^"/, ''));
  return (name) => {
    const at = lines.findIndex((line) => line.startsWith(name) && !/^[\w-]/.test(line.slice(name.length)));
    return at === -1 ? 1 : at + 1;
  };
}

/** Known icons that share a word with an unknown one ("file-image" -> file, file-text), else none. */
function nearestIcons(icon: string, known: Set<string>): string[] {
  const words = icon.split('-').filter((word) => word.length > 2);
  return [...known].filter((name) => name.split('-').some((word) => words.includes(word))).slice(0, 3);
}

/** A short report for a person or a model: counts, then every error and warning with its line. */
export function formatDiagramCheck(check: DiagramCheck): string {
  const { groups, nodes, edges } = check.stats;
  const lines = [`${check.ok ? 'OK' : 'NOT OK'}: ${groups} groups, ${nodes} nodes, ${edges} edges.`];
  for (const e of check.errors) lines.push(`error (line ${e.line}): ${e.message}`);
  for (const w of check.warnings.slice(0, 12)) lines.push(`warning (line ${w.line}): ${w.message}`);
  return lines.join('\n');
}
