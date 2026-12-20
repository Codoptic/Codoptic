import type { Definition, FileTags } from './tags';

/**
 * Which files and symbols matter most, from who uses what.
 *
 * A file that uses a name another file defines points at that file. A file many others point at ranks high, and a
 * file pointed at by files you are working on ranks higher still (personalised PageRank, the method of aider's repo
 * map). Syntax only: the match is by name, so a name defined in many files is ignored as too ambiguous.
 */
export interface RankInput {
  tags: Map<string, FileTags>;
  /** Files the task is about; ranking is centred on them and what they use. */
  focusFiles?: string[];
  /**
   * How long ranking may take (default 1.5 s). It runs on the request path, and on a very large project the graph is expensive,
   * so past this it stops adding edges and stops iterating, and what it has is the answer (QA M9).
   */
  budgetMs?: number;
}

export interface RankResult {
  fileRank: Map<string, number>;
  /** Uses of each file's definitions by other files, per name. */
  incoming: Map<string, Map<string, number>>;
}

const MAX_DEFINERS = 8;
const DAMPING = 0.85;
const ITERATIONS = 40;
const DEFAULT_BUDGET_MS = 1_500;
// A file's strongest uses only: the long tail adds edges, not signal.
const MAX_REFS_USED_PER_FILE = 120;

function nameWeight(name: string, uses: number): number {
  let weight = Math.sqrt(uses);
  // A long, specific identifier says more than `get` or `data`.
  if (name.length >= 8 && (name.includes('_') || /[a-z][A-Z]/.test(name))) weight *= 4;
  if (name.startsWith('_')) weight *= 0.1;
  if (name.length <= 2) weight *= 0.05;
  return weight;
}

/** Test and fixture files use the code but are not what a reader needs to know about it. */
export function isTestPath(file: string): boolean {
  return /(^|\/)(__tests__|__mocks__|__fixtures__|tests?|spec|e2e)\//i.test(file) || /\.(test|spec)\.[a-z]+$/i.test(file);
}

const TEST_USE_WEIGHT = 0.25;

export function rankFiles(input: RankInput): RankResult {
  const deadline = Date.now() + (input.budgetMs ?? DEFAULT_BUDGET_MS);
  const files = [...input.tags.keys()];
  const index = new Map(files.map((file, position) => [file, position]));
  const definers = new Map<string, number[]>();
  files.forEach((file, position) => {
    for (const def of input.tags.get(file)!.defs) {
      const list = definers.get(def.name) ?? [];
      if (!list.includes(position)) list.push(position);
      definers.set(def.name, list);
    }
  });

  let expired = false;
  const out: Array<Map<number, number>> = files.map(() => new Map());
  const incoming = new Map<string, Map<string, number>>();
  files.forEach((file, from) => {
    // Out of time: the files not reached have no edges, so they rank by the base share only.
    if (!expired && from % 64 === 0 && Date.now() > deadline) expired = true;
    if (expired) return;
    const refs = Object.entries(input.tags.get(file)!.refs);
    const used = refs.length > MAX_REFS_USED_PER_FILE ? refs.sort((a, b) => b[1] - a[1]).slice(0, MAX_REFS_USED_PER_FILE) : refs;
    for (const [name, uses] of used) {
      const list = definers.get(name);
      if (!list || list.length > MAX_DEFINERS) continue;
      const weight = (nameWeight(name, uses) / list.length) * (isTestPath(file) ? TEST_USE_WEIGHT : 1);
      for (const to of list) {
        if (to === from) continue;
        out[from]!.set(to, (out[from]!.get(to) ?? 0) + weight);
        const target = files[to]!;
        const names = incoming.get(target) ?? new Map<string, number>();
        names.set(name, (names.get(name) ?? 0) + uses / list.length);
        incoming.set(target, names);
      }
    }
  });

  const count = files.length;
  const focus = (input.focusFiles ?? []).map((file) => index.get(file)).filter((value): value is number => value !== undefined);
  // Teleport to the focus files when there are any, to every file when there are none.
  const personal = new Float64Array(count).fill(focus.length ? 0.02 / Math.max(1, count) : 1 / Math.max(1, count));
  if (focus.length) for (const position of focus) personal[position]! += 0.98 / focus.length;
  let rank = Float64Array.from(personal);
  const totals = out.map((edges) => [...edges.values()].reduce((sum, value) => sum + value, 0));
  for (let step = 0; step < ITERATIONS; step += 1) {
    // A few steps already give a usable order; more only sharpen it.
    if (step >= 5 && Date.now() > deadline) break;
    const next = new Float64Array(count);
    let dangling = 0;
    for (let from = 0; from < count; from += 1) {
      const share = rank[from]!;
      if (totals[from]! <= 0) {
        dangling += share;
        continue;
      }
      for (const [to, weight] of out[from]!) next[to]! += (DAMPING * share * weight) / totals[from]!;
    }
    for (let position = 0; position < count; position += 1) next[position]! += (1 - DAMPING) * personal[position]! + DAMPING * dangling * personal[position]!;
    rank = next;
  }
  return { fileRank: new Map(files.map((file, position) => [file, rank[position]!])), incoming };
}

const KIND_WEIGHT: Record<string, number> = { class: 1, interface: 1, type: 0.9, enum: 0.9, struct: 1, trait: 1, function: 0.9, const: 0.6, method: 0.45 };

/** How much a definition matters inside its file: its kind, and how much of the rest of the code uses it. */
export function definitionWeight(def: Definition, used: number): number {
  return (KIND_WEIGHT[def.kind] ?? 0.5) * (1 + Math.log1p(used));
}
