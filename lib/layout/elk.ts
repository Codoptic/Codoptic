/**
 * ELK compound-graph layout driver.
 *
 * Builds an ELK graph from a Diagram, runs `elk.layered` with hierarchical
 * compound support and orthogonal edge routing, and produces a
 * LayoutResult with absolute positions for every node, group, and edge.
 *
 * Strategy escalation: if ELK crashes or the initial algorithm fails, the
 * layout function automatically retries with progressively more conservative
 * options before propagating the error to the caller.
 */

import ELKApi from 'elkjs/lib/elk-api.js';
import type { ELK as ELKType } from 'elkjs/lib/elk-api.js';
import type { Diagram, Point } from '../ir/types';
import { groupTitleSize, edgeLabelSize } from './measure';
import { diagramComplexity } from './constants';
import { bundleEdges } from './bundleEdges';
import { layoutSequence, type SequenceGeometry } from './sequenceLayout';
import { shapeSize } from '../render/shapes';

// Singleton — created once per browser session, reset whenever the worker crashes.
// In the browser we spin up a real Web Worker (elk-worker.min.js served from /public)
// so the layout algorithm never blocks the main thread. The bundled fallback is kept
// for SSR / test environments where Worker is unavailable.
let _elk: ELKType | null = null;
// The raw Worker reference lets us terminate it on crash and add an onerror handler.
// elk-api.js's PromisedWorker never sets worker.onerror, so a crashing worker leaves
// pending layout promises hanging forever — we add the handler here to fix that.
let _elkRawWorker: Worker | null = null;
// When the worker crashes we call this to immediately reject the in-flight layout promise.
let _elkPendingReject: ((err: Error) => void) | null = null;

function resetElk() {
  if (_elkRawWorker) {
    _elkRawWorker.terminate();
    _elkRawWorker = null;
  }
  if (_elkPendingReject) {
    _elkPendingReject(new Error('ELK worker crashed (diagram too complex or internal error)'));
    _elkPendingReject = null;
  }
  _elk = null;
}

/** Terminate the ELK worker and reject any in-flight layout call. Call this on unmount. */
export function terminateElkWorker() {
  resetElk();
}

function getElk(): ELKType {
  if (_elk) return _elk;
  if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
    const worker = new Worker('/elk-worker.min.js');
    _elkRawWorker = worker;
    // elk-api.js never sets worker.onerror, so we do it here. When the ELK
    // network-simplex algorithm throws (e.g. "Invalid array length"), the worker
    // posts a global error that fires this handler — we reject the pending promise
    // and reset the singleton so the next layout call gets a fresh worker.
    worker.addEventListener('error', () => {
      const reject = _elkPendingReject;
      _elkPendingReject = null;
      _elkRawWorker = null;
      _elk = null;
      reject?.(new Error('ELK worker crashed — diagram is too complex to lay out'));
      worker.terminate();
    });
    _elk = new ELKApi({
      workerUrl: '/elk-worker.min.js',
      workerFactory: () => worker,
    }) as unknown as ELKType;
  } else {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ELKBundled = require('elkjs/lib/elk.bundled.js').default as typeof ELKApi;
    _elk = new ELKBundled() as unknown as ELKType;
  }
  return _elk;
}

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
  bends: Point[];
  /** Anchor points (start / end) used by renderer for arrow markers */
  start: Point;
  end: Point;
}

export interface LayoutResult {
  /** Absolute rect for nodes, indexed by IR id */
  nodes: Map<string, LayoutRect>;
  /** Absolute rect for groups, indexed by IR id */
  groups: Map<string, LayoutRect>;
  edges: Map<string, LayoutEdge>;
  bbox: { x: number; y: number; width: number; height: number };
  /** Sequence diagrams only: lifelines, messages, activations, notes and frames. Edges are not routed for them. */
  sequence?: SequenceGeometry;
}

interface ElkNode {
  id: string;
  width?: number;
  height?: number;
  children?: ElkNode[];
  edges?: ElkEdge[];
  labels?: Array<{ text: string; width?: number; height?: number }>;
  layoutOptions?: Record<string, string>;
}

interface ElkEdge {
  id: string;
  sources: string[];
  targets: string[];
  labels?: Array<{ text: string; width?: number; height?: number }>;
}

interface ElkLayoutNode extends ElkNode {
  x?: number;
  y?: number;
  children?: ElkLayoutNode[];
  edges?: ElkLayoutEdge[];
}

interface ElkLayoutEdge extends ElkEdge {
  sections?: Array<{
    startPoint: Point;
    endPoint: Point;
    bendPoints?: Point[];
  }>;
}

export interface LayoutOptions {
  /** Layout direction */
  direction?: 'DOWN' | 'RIGHT';
  /** Spacing between nodes inside a layer */
  nodeNodeSpacing?: number;
  /** Spacing between layers */
  layerSpacing?: number;
  /** Padding inside groups */
  groupPadding?: number;
}

const DEFAULT_OPTS: Required<LayoutOptions> = {
  direction: 'DOWN',
  nodeNodeSpacing: 28,
  layerSpacing: 48,
  groupPadding: 28,
};

// ── Strategy escalation ────────────────────────────────────────────────────────
/**
 * ELK node-placement strategies in escalation order (most accurate → most stable).
 * Each entry is tried in sequence; on worker crash the next is attempted.
 */
const ESCALATION_STRATEGIES = [
  // NETWORK_SIMPLEX: best visual quality, but quadratic memory on compound graphs —
  // crashes with "Invalid array length" above ~200 cross-group edges.
  { nodePlacement: 'NETWORK_SIMPLEX', hierarchyHandling: 'INCLUDE_CHILDREN', label: 'NETWORK_SIMPLEX' },
  // BRANDES_KOEPF: more stable on compound graphs with moderate cross-group edges.
  { nodePlacement: 'BRANDES_KOEPF',  hierarchyHandling: 'INCLUDE_CHILDREN', label: 'BRANDES_KOEPF' },
  // SIMPLE: minimal memory usage — lays out each layer greedily. Rarely fails.
  { nodePlacement: 'SIMPLE',         hierarchyHandling: 'INCLUDE_CHILDREN', label: 'SIMPLE' },
  // Flat fallback: each compound node laid out independently. Cross-group edge
  // routing may be incomplete but nodes will still be positioned correctly.
  { nodePlacement: 'BRANDES_KOEPF',  hierarchyHandling: 'SEPARATE_CHILDREN', label: 'flat BRANDES_KOEPF' },
] as const;

/**
 * Attempts a single ELK layout pass. Throws if the worker crashes or rejects.
 * Each call gets a fresh `crashPromise` so that a previous worker's onerror
 * does not bleed into the next attempt.
 */
async function tryElkLayout(elkGraph: ElkNode): Promise<ElkLayoutNode> {
  const elk = getElk();
  const crashPromise = new Promise<never>((_, reject) => {
    _elkPendingReject = reject;
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const laid = (await Promise.race([elk.layout(elkGraph as any), crashPromise])) as ElkLayoutNode;
  _elkPendingReject = null;
  return laid;
}

interface Grid {
  width: number;
  height: number;
  /** Where each box sits, from the group's corner. */
  cells: Map<string, LayoutRect>;
}

/** More unconnected boxes than this in one group are set out in rows. */
const MOST_IN_A_ROW = 4;

/**
 * Groups whose boxes have few lines between them, or none. A layered layout gives all of those the same layer, so twelve boxes made
 * one row 3,000 units wide and the whole drawing had to be shown at 5%. They are set out as a grid, and the layout sees
 * the group as one box.
 */
function gridGroups(diagram: Diagram, gap: number): Map<string, Grid> {
  const nodes = new Map(diagram.nodes.map((node) => [node.id, node]));
  const grids = new Map<string, Grid>();
  for (const group of diagram.groups) {
    const members = new Set(group.children);
    if (group.children.length <= MOST_IN_A_ROW || !group.children.every((id) => nodes.has(id))) continue;
    // A few lines inside do not make a flow: most of the boxes would still share one row.
    if (diagram.edges.filter((edge) => members.has(edge.source) && members.has(edge.target)).length > group.children.length / 2) continue;
    const sizes = group.children.map((id) => {
      const node = nodes.get(id)!;
      const size = shapeSize(node);
      return { id, width: node.width ?? size.width, height: node.height ?? size.height };
    });
    const cellWidth = Math.max(...sizes.map((size) => size.width));
    const cellHeight = Math.max(...sizes.map((size) => size.height));
    // Boxes are wider than they are tall, so this many columns comes out about one and a half times as wide as high.
    const columns = Math.min(sizes.length, Math.max(2, Math.round(Math.sqrt((sizes.length * 1.5 * (cellHeight + gap)) / (cellWidth + gap)))));
    const rows = Math.ceil(sizes.length / columns);
    const top = group.padding + 18;
    const cells = new Map(
      sizes.map(({ id, width, height }, index) => [
        id,
        {
          x: group.padding + (index % columns) * (cellWidth + gap) + (cellWidth - width) / 2,
          y: top + Math.floor(index / columns) * (cellHeight + gap) + (cellHeight - height) / 2,
          width,
          height,
        },
      ]),
    );
    grids.set(group.id, { width: group.padding * 2 + columns * cellWidth + (columns - 1) * gap, height: top + group.padding + rows * cellHeight + (rows - 1) * gap, cells });
  }
  return grids;
}

export async function layout(diagram: Diagram, opts: LayoutOptions = {}): Promise<LayoutResult> {
  if (diagram.sequence) return layoutSequence(diagram);
  const o = { ...DEFAULT_OPTS, ...opts };

  // Use the accurate cross-group × depth complexity metric to decide where in the
  // escalation sequence to start. Below score 60 we can try NETWORK_SIMPLEX first;
  // at or above that we skip straight to BRANDES_KOEPF which is more stable.
  const { score: complexity } = diagramComplexity(diagram);
  const startIndex = complexity >= 60 ? 1 : 0; // 0=NETWORK_SIMPLEX, 1=BRANDES_KOEPF

  // Build a quick lookup for groups so we can recurse children → ELK nodes.
  const groupsById = new Map(diagram.groups.map((g) => [g.id, g]));
  const nodesById = new Map(diagram.nodes.map((n) => [n.id, n]));

  const grids = gridGroups(diagram, o.nodeNodeSpacing);

  function buildChildren(parentChildren: string[]): ElkNode[] {
    const out: ElkNode[] = [];
    for (const id of parentChildren) {
      const grp = groupsById.get(id);
      if (grp) {
        const title = grp.label ?? grp.name;
        const titleSize = groupTitleSize(title);
        const grid = grids.get(grp.id);
        if (grid) {
          out.push({ id: grp.id, width: Math.max(grid.width, titleSize.width + grp.padding * 2), height: grid.height });
          continue;
        }
        out.push({
          id: grp.id,
          children: buildChildren(grp.children),
          labels: [{ text: title, width: titleSize.width, height: titleSize.height }],
          layoutOptions: {
            'elk.algorithm': 'layered',
            'elk.direction': (grp.direction ?? o.direction).toString(),
            'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
            'elk.padding': `[top=${grp.padding + 18},left=${grp.padding},bottom=${grp.padding},right=${grp.padding}]`,
            'elk.spacing.nodeNode': `${o.nodeNodeSpacing}`,
            'elk.layered.spacing.nodeNodeBetweenLayers': `${o.layerSpacing}`,
            'elk.edgeRouting': 'ORTHOGONAL',
            // Wide enough for its own title, which otherwise ran past the group's edge.
            'elk.nodeSize.constraints': 'MINIMUM_SIZE',
            // elkjs lays a top-to-bottom picture out on its side and does not turn this pair with it.
            'elk.nodeSize.minimum': /DOWN|UP/.test(String(o.direction)) ? `(0, ${titleSize.width + 20})` : `(${titleSize.width + 20}, 0)`,
          },
        });
        continue;
      }
      const node = nodesById.get(id);
      if (node) {
        const sz = shapeSize(node);
        out.push({
          id: node.id,
          width: node.width ?? sz.width,
          height: node.height ?? sz.height,
        });
      }
    }
    return out;
  }

  const rootChildren = buildChildren(diagram.roots);

  // ── Edge bundling ─────────────────────────────────────────────────────────
  // Deduplicate edges by (srcTopAncestor, tgtTopAncestor) before passing to
  // ELK. This reduces the cross-group edge count — the primary driver of ELK's
  // NETWORK_SIMPLEX memory usage — without losing any edges in the final render
  // (bundled siblings get routes via routeEdgePath's automaticRoute fallback).
  const parentOf = new Map(diagram.groups.flatMap((group) => group.children.map((child) => [child, group.id] as const)));
  const { elkEdges: bundledEdgeList } = bundleEdges(diagram);
  const inGrid = (e: { source: string; target: string }) => parentOf.get(e.source) === parentOf.get(e.target) && grids.has(parentOf.get(e.source) ?? '');
  const elkEdges: ElkEdge[] = bundledEdgeList.filter((e) => !inGrid(e)).map((e) => {
    const labelSize = e.label ? edgeLabelSize(e.label) : null;
    return {
      id: e.id,
      sources: [grids.has(parentOf.get(e.source) ?? '') ? parentOf.get(e.source)! : e.source],
      targets: [grids.has(parentOf.get(e.target) ?? '') ? parentOf.get(e.target)! : e.target],
      labels:
        e.label && labelSize
          ? [{ text: e.label, width: labelSize.width, height: labelSize.height }]
          : undefined,
    };
  });

  // Base layout options shared by all strategy attempts.
  const baseLayoutOptions: Record<string, string> = {
    'elk.algorithm': 'layered',
    'elk.direction': o.direction,
    'elk.spacing.nodeNode': `${o.nodeNodeSpacing}`,
    'elk.layered.spacing.nodeNodeBetweenLayers': `${o.layerSpacing}`,
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.padding': `[top=24,left=24,bottom=24,right=24]`,
    'elk.layered.crossingMinimization.semiInteractive': 'true',
    'elk.layered.mergeEdges': 'true',
    // DEPTH_FIRST cycle-breaking is more stable on complex diagrams with back-edges.
    'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST',
  };

  const baseGraph: ElkNode = {
    id: 'root',
    children: rootChildren,
    edges: elkEdges,
    // layoutOptions filled per-attempt in the escalation loop below
    layoutOptions: {},
  };

  // ── Strategy escalation loop ───────────────────────────────────────────────
  // Try ELK strategies from startIndex onward; escalate on any crash.
  // After a worker crash getElk() creates a fresh worker on the next call.
  const strategySlice = ESCALATION_STRATEGIES.slice(startIndex);
  let laid: ElkLayoutNode | null = null;

  for (let i = 0; i < strategySlice.length; i++) {
    const strat = strategySlice[i]!;
    const elkGraph: ElkNode = {
      ...baseGraph,
      layoutOptions: {
        ...baseLayoutOptions,
        'elk.hierarchyHandling': strat.hierarchyHandling,
        'elk.layered.nodePlacement.strategy': strat.nodePlacement,
      },
    };
    try {
      laid = await tryElkLayout(elkGraph);
      if (i > 0) {
        console.info(`[ELK] Escalated to strategy: ${strat.label} (attempt ${i + 1})`);
      }
      break; // success — stop escalating
    } catch (err) {
      console.info(
        `[ELK] Strategy ${strat.label} failed:`,
        err instanceof Error ? err.message : err,
      );
      if (i === strategySlice.length - 1) throw err; // exhausted all strategies
      // Otherwise loop — getElk() will provide a fresh worker on next tryElkLayout call
    }
  }

  // TypeScript narrowing: laid is guaranteed non-null here (we either broke out
  // of the loop on success or threw on exhaustion above).
  const laid_ = laid!;

  const result: LayoutResult = {
    nodes: new Map(),
    groups: new Map(),
    edges: new Map(),
    bbox: { x: 0, y: 0, width: 0, height: 0 },
  };

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;

  function walk(node: ElkLayoutNode, ox: number, oy: number) {
    const x = (node.x ?? 0) + ox;
    const y = (node.y ?? 0) + oy;
    const w = node.width ?? 0;
    const h = node.height ?? 0;
    const isGroup = groupsById.has(node.id);
    const rect: LayoutRect = { x, y, width: w, height: h };
    if (node.id !== 'root') {
      if (isGroup) result.groups.set(node.id, rect);
      else result.nodes.set(node.id, rect);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }
    for (const child of node.children ?? []) walk(child, x, y);
    for (const [id, cell] of grids.get(node.id)?.cells ?? []) result.nodes.set(id, { ...cell, x: cell.x + x, y: cell.y + y });
    for (const edge of node.edges ?? []) {
      const sec = edge.sections?.[0];
      // An edge routed to a grid's border does not reach its box, so the renderer draws the whole line instead.
      if (!sec || grids.has(edge.sources[0] ?? '') || grids.has(edge.targets[0] ?? '')) continue;
      result.edges.set(edge.id, {
        id: edge.id,
        source: edge.sources[0] ?? '',
        target: edge.targets[0] ?? '',
        bends: sec.bendPoints?.map((p) => ({ x: p.x + x, y: p.y + y })) ?? [],
        start: { x: sec.startPoint.x + x, y: sec.startPoint.y + y },
        end: { x: sec.endPoint.x + x, y: sec.endPoint.y + y },
      });
    }
  }

  walk(laid_, 0, 0);

  if (!isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = laid_.width ?? 800;
    maxY = laid_.height ?? 600;
  }

  result.bbox = {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };

  return result;
}
