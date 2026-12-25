/**
 * Builds the before and after architecture of the files one Code Space run changed.
 *
 * Deterministic: no model call. The graph is the changed files plus the files one import step away from them,
 * with the import links that were added, removed or kept. "Before" comes from the run's recorded before-content
 * (the applied change ledger); "after" comes from the files as they are now. The result is Codoptic DSL text, so the
 * existing compiler and renderer draw it.
 */
import { extractLocalImportSpecifiers } from '@/lib/code-space/runtime/symbolScanner';
import { resolveLocalImport } from '@/lib/code-space/runtime/dependencyTrace';
import { normalizeContextPath } from '@/lib/code-space/runtime/repoMap';
import { sanitizeDslPropValue } from '@/lib/dsl/sanitize';

/** A diagram shows at most this many files. Changed files beyond it make the change too large to draw. */
export const MAX_DIAGRAM_NODES = 30;

const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|rb|php|cs|vue|svelte)$/i;

export function isDiagramCodeFile(filePath: string): boolean {
  return CODE_FILE_RE.test(filePath);
}

export interface ChangedFile {
  path: string;
  /** Content before the run. Empty for a file the run created, and for a file that was empty before. */
  beforeContent: string;
  deleted?: boolean;
}

export type ChangeKind = 'added' | 'removed' | 'changed';
export type NodeStatus = ChangeKind | 'unchanged';
export type EdgeStatus = 'added' | 'removed' | 'kept';
export type DiagramView = 'before' | 'after' | 'both';

export interface ChangeGraphNode {
  path: string;
  status: NodeStatus;
  inBefore: boolean;
  inAfter: boolean;
}

export interface ChangeGraphEdge {
  from: string;
  to: string;
  status: EdgeStatus;
}

export type ChangeGraphResult =
  | { status: 'empty'; message: string }
  | { status: 'too_large'; message: string; changedCount: number; limit: number }
  | {
      status: 'ok';
      nodes: ChangeGraphNode[];
      edges: ChangeGraphEdge[];
      /** Files one import step away that were left out to stay within the limit. */
      droppedNeighbours: number;
      counts: Record<ChangeKind, number>;
      /** DSL per view. A view with nothing in it is null: for example "before" when the run only created files. */
      dsl: Record<DiagramView, string | null>;
    };

export interface BuildChangeGraphInput {
  changes: ChangedFile[];
  /** Current content of every code file the graph may use, keyed by project-relative path. */
  afterFiles: Map<string, string>;
}

const edgeKey = (from: string, to: string) => `${from}\u0000${to}`;
const splitEdgeKey = (key: string): [string, string] => {
  const [from = '', to = ''] = key.split('\u0000');
  return [from, to];
};

/** Import links between the files in one snapshot. Only relative imports resolve; package imports are not drawn. */
function importEdges(files: Map<string, string>): Set<string> {
  const candidates = new Set(files.keys());
  const edges = new Set<string>();
  for (const [file, content] of files) {
    for (const specifier of extractLocalImportSpecifiers(content)) {
      const target = resolveLocalImport(file, specifier, candidates);
      if (target && target !== file) edges.add(edgeKey(file, target));
    }
  }
  return edges;
}

export function buildChangeGraph({ changes, afterFiles }: BuildChangeGraphInput): ChangeGraphResult {
  const changeByPath = new Map<string, ChangeKind>();
  const beforeByPath = new Map<string, string>();
  for (const change of changes) {
    const filePath = normalizeContextPath(change.path);
    if (!isDiagramCodeFile(filePath)) continue;
    const inAfter = afterFiles.has(filePath) && !change.deleted;
    // Changed and then put back: the run left it as it was.
    if (inAfter && afterFiles.get(filePath) === change.beforeContent) continue;
    if (!inAfter) {
      // Never existed before either: nothing to draw for it.
      if (change.beforeContent === '') continue;
      changeByPath.set(filePath, 'removed');
    } else if (change.beforeContent === '') {
      changeByPath.set(filePath, 'added');
    } else {
      changeByPath.set(filePath, 'changed');
    }
    beforeByPath.set(filePath, change.beforeContent);
  }

  if (changeByPath.size === 0) {
    return { status: 'empty', message: 'This run changed no code files, so there is no change to draw.' };
  }
  if (changeByPath.size > MAX_DIAGRAM_NODES) {
    return {
      status: 'too_large',
      message: `This run changed ${changeByPath.size} code files. A diagram can show up to ${MAX_DIAGRAM_NODES}, so open the changed files from the list instead.`,
      changedCount: changeByPath.size,
      limit: MAX_DIAGRAM_NODES,
    };
  }

  // The before snapshot: the files now, with every changed file put back to its recorded before-content.
  const beforeFiles = new Map(afterFiles);
  for (const [filePath, kind] of changeByPath) {
    if (kind === 'added') beforeFiles.delete(filePath);
    else beforeFiles.set(filePath, beforeByPath.get(filePath) ?? '');
  }
  // A removed file is absent from the after snapshot even if a stale copy was read.
  const afterSnapshot = new Map(afterFiles);
  for (const [filePath, kind] of changeByPath) if (kind === 'removed') afterSnapshot.delete(filePath);

  const beforeEdges = importEdges(beforeFiles);
  const afterEdges = importEdges(afterSnapshot);
  const relevant = new Map<string, EdgeStatus>();
  for (const key of new Set([...beforeEdges, ...afterEdges])) {
    const [from, to] = splitEdgeKey(key);
    if (!changeByPath.has(from) && !changeByPath.has(to)) continue;
    const inBefore = beforeEdges.has(key);
    const inAfter = afterEdges.has(key);
    relevant.set(key, inBefore && inAfter ? 'kept' : inAfter ? 'added' : 'removed');
  }

  // One step out: unchanged files linked to a changed file. The best-connected go first, then by path.
  const neighbourScore = new Map<string, number>();
  for (const key of relevant.keys()) {
    const [from, to] = splitEdgeKey(key);
    if (!changeByPath.has(from)) neighbourScore.set(from, (neighbourScore.get(from) ?? 0) + 1);
    if (!changeByPath.has(to)) neighbourScore.set(to, (neighbourScore.get(to) ?? 0) + 1);
  }
  const neighbours = [...neighbourScore.keys()].sort((a, b) => (neighbourScore.get(b)! - neighbourScore.get(a)!) || a.localeCompare(b));
  const room = MAX_DIAGRAM_NODES - changeByPath.size;
  const kept = new Set(neighbours.slice(0, room));
  const droppedNeighbours = neighbours.length - kept.size;

  const nodePaths = [...changeByPath.keys(), ...kept];
  const nodeSet = new Set(nodePaths);
  const nodes: ChangeGraphNode[] = nodePaths.sort((a, b) => a.localeCompare(b)).map((filePath) => ({
    path: filePath,
    status: changeByPath.get(filePath) ?? 'unchanged',
    inBefore: beforeFiles.has(filePath),
    inAfter: afterSnapshot.has(filePath),
  }));
  const edges: ChangeGraphEdge[] = [...relevant.entries()]
    .map(([key, status]) => {
      const [from, to] = splitEdgeKey(key);
      return { from, to, status };
    })
    .filter((edge) => nodeSet.has(edge.from) && nodeSet.has(edge.to))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  const counts: Record<ChangeKind, number> = { added: 0, removed: 0, changed: 0 };
  for (const kind of changeByPath.values()) counts[kind] += 1;

  const dsl: Record<DiagramView, string | null> = {
    before: viewDsl(nodes, edges, 'before'),
    after: viewDsl(nodes, edges, 'after'),
    both: viewDsl(nodes, edges, 'both'),
  };
  return { status: 'ok', nodes, edges, droppedNeighbours, counts, dsl };
}

const NODE_MARK: Record<NodeStatus, string> = { added: '+', removed: '\u2212', changed: '~', unchanged: '' };
const NODE_COLOUR: Partial<Record<NodeStatus, string>> = { added: 'green', removed: 'red', changed: 'amber' };
const NODE_WORD: Record<NodeStatus, string> = {
  added: 'added in this run',
  removed: 'removed in this run',
  changed: 'changed in this run',
  unchanged: 'not changed; imports a changed file or is imported by one',
};

/** The DSL for one view. Nodes and edges are filtered to what existed in that view. Null when the view is empty. */
export function viewDsl(nodes: ChangeGraphNode[], edges: ChangeGraphEdge[], view: DiagramView): string | null {
  const inView = (node: ChangeGraphNode) => (view === 'before' ? node.inBefore : view === 'after' ? node.inAfter : true);
  const shown = nodes.filter(inView);
  if (shown.length === 0) return null;
  const shownSet = new Set(shown.map((node) => node.path));
  const shownEdges = edges.filter((edge) => {
    if (!shownSet.has(edge.from) || !shownSet.has(edge.to)) return false;
    if (view === 'before') return edge.status !== 'added';
    if (view === 'after') return edge.status !== 'removed';
    return true;
  });

  // Folders become nested groups, so the picture reads as the project's layout.
  interface Folder { name: string; groups: Map<string, Folder>; files: ChangeGraphNode[] }
  const root: Folder = { name: '', groups: new Map(), files: [] };
  for (const node of shown) {
    const parts = node.path.split('/');
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      let child = folder.groups.get(part);
      if (!child) {
        child = { name: part, groups: new Map(), files: [] };
        folder.groups.set(part, child);
      }
      folder = child;
    }
    folder.files.push(node);
  }

  const ids = new Map<string, string>();
  shown.forEach((node, index) => ids.set(node.path, `n${index + 1}`));
  const lines: string[] = [];
  let groupCount = 0;
  const q = (value: string) => `"${sanitizeDslPropValue(value).replace(/"/g, "'")}"`;
  const emit = (folder: Folder, indent: string) => {
    for (const child of [...folder.groups.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      groupCount += 1;
      lines.push(`${indent}g${groupCount} [label: ${q(child.name)}, color: gray] {`);
      emit(child, `${indent}  `);
      lines.push(`${indent}}`);
    }
    for (const node of folder.files.sort((a, b) => a.path.localeCompare(b.path))) {
      const basename = node.path.split('/').pop() ?? node.path;
      const mark = NODE_MARK[node.status];
      const label = mark ? `${mark} ${basename}` : basename;
      const colour = NODE_COLOUR[node.status];
      const props = [`label: ${q(label)}`, `source: ${q(node.path)}`, `note: ${q(NODE_WORD[node.status])}`];
      if (colour) props.push(`color: ${colour}`);
      lines.push(`${indent}${ids.get(node.path)} [${props.join(', ')}]`);
    }
  };
  emit(root, '');

  for (const edge of shownEdges) {
    const from = ids.get(edge.from);
    const to = ids.get(edge.to);
    if (!from || !to) continue;
    if (edge.status === 'added') lines.push(`${from} > ${to} [color: green, label: "+ import added"]`);
    else if (edge.status === 'removed') lines.push(`${from} > ${to} [color: red, style: dashed, label: "\u2212 import removed"]`);
    else lines.push(`${from} > ${to}`);
  }
  return lines.join('\n');
}

