/**
 * In-memory LRU cache for ELK layout results.
 *
 * Keyed by the diagram's structural data as text (nodes, groups, edges,
 * roots) and the layout options. Avoids rerunning the full ELK layout when the
 * DSL hasn't changed in a way that moves anything (e.g. colours, theme switches).
 *
 * Capacity: MAX_ENTRIES results, evicted in insertion order (oldest first).
 */
import type { Diagram } from '../ir/types';
import type { LayoutOptions, LayoutResult } from './elk';

const MAX_ENTRIES = 20;
// Bump when cacheable routing behavior changes so refreshes do not replay
// stale edge geometry from a previous routing strategy.
const ROUTING_CACHE_VERSION = 3;

// The cache — plain Map used as an LRU (Map insertion order is stable in V8).
const cache = new Map<string, LayoutResult>();

/**
 * Computes a stable cache key from the diagram's structural shape and layout
 * options. Excludes diagnostics and volatile metadata (source text, generatedAt).
 * Node/group/edge arrays preserve source-declaration order from the compiler, so
 * JSON.stringify is stable across calls for the same DSL.
 */
export function diagramHash(diagram: Diagram, opts: LayoutOptions): string {
  const structural = {
    routingCacheVersion: ROUTING_CACHE_VERSION,
    // Everything a box's size or an edge's label space comes from. With ids alone, a renamed box kept its old width.
    nodes: diagram.nodes.map((n) => [n.id, n.parentId, n.width, n.height, n.name, n.label, n.icon, n.shape, n.fields, n.methods]),
    groups: diagram.groups.map((g) => [g.id, g.parentId, g.direction, g.padding, g.children, g.name, g.label, g.icon, g.collapsed]),
    edges: diagram.edges.map((e) => [e.id, e.source, e.target, e.kind, e.label, e.relation]),
    roots: diagram.roots,
    // A sequence diagram draws messages and their words in the order written, so the same nodes and edges lay out
    // differently: without this a cached flow layout was replayed for it.
    sequence: diagram.sequence,
  };
  // The full text is the key, not a 32-bit hash of it: two different diagrams must never share a cached layout.
  return JSON.stringify(structural) + '|' + JSON.stringify(opts);
}

// ── Cache API ─────────────────────────────────────────────────────────────────
/** Returns a cached LayoutResult and refreshes its LRU position. */
export function cacheGet(key: string): LayoutResult | undefined {
  const result = cache.get(key);
  if (result !== undefined) {
    // Refresh LRU position — delete + re-insert moves to end of insertion order
    cache.delete(key);
    cache.set(key, result);
  }
  return result;
}

/** Stores a LayoutResult, evicting the oldest entry if over capacity. */
export function cacheSet(key: string, result: LayoutResult): void {
  if (cache.has(key)) cache.delete(key); // refresh position if already present
  cache.set(key, result);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/** Removes all cached results. Call when node sizes change (e.g. measure changes). */
export function cacheClear(): void {
  cache.clear();
}
