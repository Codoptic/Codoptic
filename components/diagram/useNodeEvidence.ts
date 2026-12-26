'use client';

import { useEffect, useState } from 'react';
import type { DriftReport } from '@/lib/diagram-drift/checkDrift';
import { nodeEvidence, type NodeEvidence } from '@/lib/diagram-drift/evidence';
import type { DiagramSource } from '@/lib/state/projectStorage';

/** Waits this long after the last edit, so typing does not start a check per key. */
export const EVIDENCE_DEBOUNCE_MS = 700;
const CACHE_LIMIT = 30;

export type Evidence = Record<string, NodeEvidence>;

// Keyed by repository, commit and diagram text: the same text on the same commit gives the same answer.
const cache = new Map<string, Evidence>();

export function evidenceKey(root: string, commit: string | null, dsl: string): string {
  return JSON.stringify([root, commit ?? '', dsl]);
}

function remember(key: string, value: Evidence): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
}

/**
 * The source state of each box in a diagram that came from a repository. Null when there is no repository, the
 * check is off, or it failed. The last answer stays while a new one is pending, so badges do not flicker as you type.
 */
export function useNodeEvidence(source: DiagramSource | null, dsl: string, enabled: boolean): Evidence | null {
  const root = source?.root ?? null;
  const commit = source?.commit ?? null;
  const lines = source?.lines;
  const [result, setResult] = useState<Evidence | null>(null);

  useEffect(() => {
    if (!enabled || !root) {
      setResult(null);
      return;
    }
    const key = evidenceKey(root, commit, dsl);
    const hit = cache.get(key);
    if (hit) {
      setResult(hit);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/diagram-drift', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootPath: root, dsl, commit, lines }),
        });
        if (!res.ok) throw new Error('The check could not run.');
        const evidence = nodeEvidence(dsl, (await res.json()) as DriftReport);
        remember(key, evidence);
        if (!cancelled) setResult(evidence);
      } catch {
        // No badges rather than a guessed state.
        if (!cancelled) setResult(null);
      }
    }, EVIDENCE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [root, commit, lines, dsl, enabled]);

  return result;
}
