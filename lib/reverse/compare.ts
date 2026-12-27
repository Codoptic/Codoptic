import type { Fact, Scan } from './scan';

export interface CompareItem {
  kind: string;
  key: string;
  from?: Fact;
  to?: Fact;
}

export interface Comparison {
  added: CompareItem[];
  removed: CompareItem[];
  changed: CompareItem[];
}

/** Facts keyed by kind and identity. The first fact for a key wins, so a repeated route counts once. */
function indexFacts(facts: Fact[]): Map<string, Fact> {
  const index = new Map<string, Fact>();
  for (const fact of facts) {
    if (fact.kind === 'secret') continue;
    const key = `${fact.kind}\u0001${fact.key ?? fact.value ?? fact.quote}`;
    if (!index.has(key)) index.set(key, fact);
  }
  return index;
}

/**
 * Differences between two extractions by identity (routes, endpoints, dependencies, files, strings and so on).
 * A change means the same identity with a different value, such as a dependency range or an HAR status.
 */
export function compareScans(a: Scan, b: Scan): Comparison {
  const left = indexFacts(a.facts);
  const right = indexFacts(b.facts);
  const out: Comparison = { added: [], removed: [], changed: [] };
  for (const [key, fact] of right) {
    const [kind, identity] = splitKey(key);
    const before = left.get(key);
    if (!before) out.added.push({ kind, key: identity, to: fact });
    else if ((before.value ?? '') !== (fact.value ?? '')) out.changed.push({ kind, key: identity, from: before, to: fact });
  }
  for (const [key, fact] of left) {
    if (!right.has(key)) {
      const [kind, identity] = splitKey(key);
      out.removed.push({ kind, key: identity, from: fact });
    }
  }
  return out;
}

function splitKey(key: string): [string, string] {
  const at = key.indexOf('\u0001');
  return [key.slice(0, at), key.slice(at + 1)];
}
