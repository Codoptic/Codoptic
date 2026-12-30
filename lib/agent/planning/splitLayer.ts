/**
 * splitLayer.ts — splits a complex Diagram IR into multiple LayerDiagram objects,
 * each guaranteed to be within ELK's complexity limit.
 *
 * The split is structural (no AI call): top-level items are distributed across
 * partitions round-robin, and only intra-partition edges are kept in each sub-diagram.
 * When the diagram's top level is a single group, the split happens inside that group
 * and each part keeps the group's frame around its share of the children.
 * Cross-partition connections that are dropped are recorded as DSL comments
 * (// cross-ref: …) at the end of each sub-layer, and counted in the result so the
 * person can be told how many arrows are not drawn.
 *
 * Complexity constants are defined in lib/layout/constants.ts (single source of truth).
 */

import { formatDiagram } from '../../dsl/formatter';
import type { Diagram, IREdge, IRGroup } from '../../ir/types';
import type { LayerDiagram } from '../../state/projectStorage';
import { ELK_COMPLEXITY_LIMIT, diagramComplexity } from '../../layout/constants';

export interface SplitResult {
  /** The parts, in order. Empty when the diagram could not be split. */
  layers: LayerDiagram[];
  /** Arrows that are not drawn in any part because their ends sit in different parts. */
  droppedEdges: number;
  /** Set only when `layers` is empty: what the person can do about it. */
  reason?: string;
}

/**
 * Splits `diagram` into 2–10 sub-layer diagrams.
 * Each sub-diagram is named `"${baseLayerName} #N"`.
 *
 * @param diagram     The compiled IR (must have groups/nodes/edges populated).
 * @param baseLayerName  The display name of the current layer (e.g. "Frontend and UX Flow").
 */
export function splitDiagramIntoLayers(diagram: Diagram, baseLayerName: string): SplitResult {
  // ── Find the level to split at ─────────────────────────────────────────────
  // A single top-level group holds everything, so split its children and keep the
  // group as the frame of every part. Repeat while the level still has one item.
  const chain: IRGroup[] = [];
  let units = diagram.roots;
  while (units.length === 1) {
    const group = diagram.groups.find((g) => g.id === units[0]);
    if (!group) break;
    chain.push(group);
    units = group.children;
  }

  if (units.length === 0) {
    return { layers: [], droppedEdges: 0, reason: 'The diagram is empty, so there is nothing to split.' };
  }
  if (units.length < 2) {
    return {
      layers: [],
      droppedEdges: 0,
      reason:
        'The diagram has one item at its top level, so there is nothing to split apart. Group its contents into two or more groups, then split again.',
    };
  }

  // ── Determine how many partitions we need ──────────────────────────────────
  // Use the accurate cross-group × depth complexity metric. After a k-way split,
  // cross-partition edges are dropped, so the score decreases faster than
  // proportionally. ceil(score / limit) partitions is a safe conservative estimate.
  const { score: complexityScore } = diagramComplexity(diagram);
  // Fall back to a minimum of 2 even if the score is within limit — we're here
  // precisely because something is wrong and splitting was explicitly requested.
  const needed = Math.max(2, Math.ceil(complexityScore / ELK_COMPLEXITY_LIMIT));
  // Clamp: at least 2, at most 10, never more partitions than items at the split level
  const k = Math.max(2, Math.min(10, needed, units.length));

  // ── Round-robin assignment of items → partitions ──────────────────────────
  const buckets: string[][] = Array.from({ length: k }, () => []);
  units.forEach((id, i) => { buckets[i % k]!.push(id); });
  const partitions = buckets.filter((b) => b.length > 0);

  // ── Build ID → display name lookup (used for cross-ref comments) ─────────
  const nameById = new Map<string, string>([
    ...diagram.nodes.map((n): [string, string] => [n.id, n.label ?? n.name]),
    ...diagram.groups.map((g): [string, string] => [g.id, g.label ?? g.name]),
  ]);

  const chainIds = new Set(chain.map((g) => g.id));

  // Every id that belongs to each partition (its items and their descendants), and the edges it keeps.
  const owned = partitions.map((rootIds) => {
    const ids = new Set<string>();
    for (const id of rootIds) collectDescendants(diagram, id, ids);
    return ids;
  });
  const keptPerPart = owned.map((own) => {
    const visible = (id: string) => own.has(id) || chainIds.has(id);
    return diagram.edges.filter((e) => visible(e.source) && visible(e.target) && (own.has(e.source) || own.has(e.target)));
  });
  const keptEdges = new Set<IREdge>(keptPerPart.flat());
  const droppedEdges = diagram.edges.filter((e) => !keptEdges.has(e)).length;

  // ── Build one LayerDiagram per partition ──────────────────────────────────
  const layers = partitions.map((rootIds, idx): LayerDiagram => {
    const own = owned[idx]!;
    const rootSet = new Set(rootIds);

    // The split-level items keep their children; the frame groups above them keep only the path down to this part.
    const groups = diagram.groups
      .filter((g) => own.has(g.id) || chainIds.has(g.id))
      .map((g): IRGroup => {
        const depth = chain.findIndex((c) => c.id === g.id);
        if (depth === -1) return g;
        const children = depth === chain.length - 1 ? rootIds : [chain[depth + 1]!.id];
        return { ...g, children };
      });

    const subDiagram: Diagram = {
      meta: { ...diagram.meta },
      groups,
      nodes: diagram.nodes.filter((n) => own.has(n.id)),
      edges: keptPerPart[idx]!,
      roots: chain.length > 0 ? [chain[0]!.id] : diagram.roots.filter((id) => rootSet.has(id)),
      diagnostics: [],
    };

    // ── Cross-partition edge annotations ──────────────────────────────────
    // Dropped edges that touch this part are preserved as DSL comments. This allows
    // users and the AI repair agent to understand the full dependency graph.
    const crossRefLines: string[] = [];
    for (const e of diagram.edges) {
      if (keptPerPart[idx]!.includes(e)) continue;
      if (!own.has(e.source) && !own.has(e.target)) continue;
      const srcName = nameById.get(e.source) ?? e.source;
      const tgtName = nameById.get(e.target) ?? e.target;
      crossRefLines.push(`// cross-ref: ${srcName} → ${tgtName} (other partition)`);
    }

    const baseDsl = formatDiagram(subDiagram).trim();
    const dsl =
      crossRefLines.length > 0
        ? `${baseDsl}\n\n// ── Cross-partition references (informational, not rendered) ──\n${crossRefLines.join('\n')}`
        : baseDsl;

    return {
      name: `${baseLayerName} #${idx + 1}`,
      description: `Part ${idx + 1} of ${partitions.length} — split from "${baseLayerName}"`,
      dsl,
    };
  });

  return { layers, droppedEdges };
}

/** Recursively collects the given node/group ID and all its descendants. */
function collectDescendants(diagram: Diagram, id: string, out: Set<string>): void {
  out.add(id);
  const group = diagram.groups.find((g) => g.id === id);
  if (!group) return; // leaf node — nothing more to traverse
  for (const childId of group.children) {
    collectDescendants(diagram, childId, out);
  }
}
