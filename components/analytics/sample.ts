import { USAGE_KINDS, type UsageDay, type UsageKind, type UsageReport } from '@/lib/analytics/types';
import type { AgentId } from '@/lib/agents/outside/types';

/**
 * A seeded fixture of the usage report, for tests and for `?sample=1` in development only. The same seed always gives the same year,
 * so screenshots and snapshot tests stay stable. It is built from the same shape as the route, and never reaches production.
 */

export type SampleShape = 'year' | 'one-day' | 'empty';

const KIND_WEIGHT: Record<UsageKind, number> = { chat: 60, helper: 12, check: 8, diagram: 6, research: 4, search: 4, picture: 2, voice: 1, other: 3, elsewhere: 0 };
const MODELS = ['sonnet-5.6', 'opus-5.6', 'haiku-5.5', 'gpt-6-luna'] as const;
const AGENTS: AgentId[] = ['codoptic', 'codoptic', 'claude-code', 'codex'];
const PROJECTS = ['Codoptic', 'fretboard', 'dls-optimize'];
const TOOLS = ['read_file', 'search_code', 'run_tests', 'edit_file', 'shell'];

/** A small deterministic random source (mulberry32). */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function pickWeighted<T extends string>(rand: () => number, weights: Record<T, number>): T {
  const keys = Object.keys(weights) as T[];
  const total = keys.reduce((sum, k) => sum + weights[k], 0);
  let r = rand() * total;
  for (const k of keys) {
    r -= weights[k];
    if (r < 0) return k;
  }
  return keys[keys.length - 1]!;
}

function emptyDay(day: string): UsageDay {
  return { day, tokens: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, usd: 0, replies: 0, toolCalls: 0, runs: 0, byKind: {}, byModel: {}, byAgent: {} };
}

/** Builds one day with per-kind, per-model and per-agent figures that all add up to its total. */
function sampleDay(rand: () => number, day: string, weekday: number, force = false): UsageDay {
  // Quiet at weekends, a few idle days, the odd heavy day.
  const idle = !force && rand() < 0.22;
  if (idle) return emptyDay(day);
  const base = (weekday === 0 || weekday === 6 ? 0.35 : 1) * (0.2 + rand());
  const heavy = rand() < 0.06 ? 6 : 1;
  const tokens = Math.round(base * heavy * 2_400_000 + rand() * 200_000);
  const replies = Math.max(1, Math.round(tokens / 90_000));
  const byKind: UsageDay['byKind'] = {};
  const byModel: Record<string, number> = {};
  const byAgent: UsageDay['byAgent'] = {};
  let left = tokens;
  for (let i = 0; i < 3; i++) {
    const kind = pickWeighted(rand, KIND_WEIGHT);
    const part = i === 2 ? left : Math.round(left * (0.3 + rand() * 0.4));
    left -= part;
    byKind[kind] = (byKind[kind] ?? 0) + part;
  }
  left = tokens;
  for (let i = 0; i < MODELS.length - 1; i++) {
    const model = MODELS[i]!;
    const part = Math.round(left * (i === 0 ? 0.55 : 0.2 + rand() * 0.15));
    if (part > 0) byModel[model] = part;
    left -= part;
  }
  if (left > 0) byModel[MODELS[MODELS.length - 1]!] = left;
  const agentPick = AGENTS[Math.floor(rand() * AGENTS.length)];
  byAgent[agentPick!] = tokens;
  const inputTokens = Math.round(tokens * 0.8);
  return {
    day,
    tokens,
    inputTokens,
    outputTokens: tokens - inputTokens,
    cachedTokens: Math.round(inputTokens * 0.4),
    usd: 0,
    replies,
    toolCalls: Math.round(replies * 1.6),
    runs: Math.max(1, Math.round(replies / 12)),
    byKind,
    byModel,
    byAgent,
  };
}

/** A report for `days` days ending on `end` (YYYY-MM-DD), oldest first. */
export function buildSampleReport(options: { days: number; end?: string; shape?: SampleShape; seed?: number }): UsageReport {
  const { days, end = '2026-12-27', shape = 'year', seed = 20261227 } = options;
  const rand = seeded(seed);
  const start = addDays(end, -(days - 1));
  const rows: UsageDay[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (shape === 'empty') rows.push(emptyDay(day));
    else if (shape === 'one-day') rows.push(i === days - 1 ? sampleDay(seeded(seed + 1), day, 2, true) : emptyDay(day));
    else rows.push(sampleDay(rand, day, weekday));
  }
  return reportFromDays(rows, { days, end, start });
}

/** Totals, models, streaks and filter choices computed from the day rows, so every figure agrees with them. */
export function reportFromDays(rows: UsageDay[], meta: { days: number; end: string; start: string }): UsageReport {
  const sum = (pick: (d: UsageDay) => number) => rows.reduce((s, d) => s + pick(d), 0);
  const totals = {
    tokens: sum((d) => d.tokens),
    inputTokens: sum((d) => d.inputTokens),
    outputTokens: sum((d) => d.outputTokens),
    cachedTokens: sum((d) => d.cachedTokens),
    usd: sum((d) => d.usd),
    replies: sum((d) => d.replies),
    toolCalls: sum((d) => d.toolCalls),
    runs: sum((d) => d.runs),
    activeDays: rows.filter((d) => d.tokens > 0).length,
    estimatedShare: 0,
  };
  const modelMap = new Map<string, { model: string; provider: string; tokens: number; usd: number; replies: number }>();
  for (const d of rows) {
    for (const [model, tokens] of Object.entries(d.byModel)) {
      const row = modelMap.get(model) ?? { model, provider: model.startsWith('gpt') ? 'openai' : 'anthropic', tokens: 0, usd: 0, replies: 0 };
      row.tokens += tokens;
      modelMap.set(model, row);
    }
  }
  const projects = PROJECTS.map((project, i) => ({ project, tokens: Math.round(totals.tokens * (([0.6, 0.27, 0.13] as number[])[i] ?? 0)) }));
  const agentTotals = new Map<AgentId, number>();
  for (const d of rows) for (const [agent, tokens] of Object.entries(d.byAgent) as Array<[AgentId, number]>) agentTotals.set(agent, (agentTotals.get(agent) ?? 0) + tokens);
  const busiestRow = rows.reduce<UsageDay | undefined>((best, d) => (d.tokens > (best?.tokens ?? 0) ? d : best), undefined);
  // A streak counts from today back, and the longest run inside the range.
  let longest = 0;
  let run = 0;
  for (const d of rows) {
    run = d.tokens > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  let current = 0;
  for (let i = rows.length - 1; i >= 0 && (rows[i]?.tokens ?? 0) > 0; i--) current++;
  return {
    filter: { days: meta.days },
    days: rows,
    totals,
    models: [...modelMap.values()].sort((a, b) => b.tokens - a.tokens),
    tools: TOOLS.map((tool, i) => ({ tool, calls: Math.round(totals.toolCalls * (([0.4, 0.25, 0.15, 0.12, 0.08] as number[])[i] ?? 0)) })),
    projects,
    agents: [...agentTotals.entries()].map(([agent, tokens]) => ({ agent, tokens })).sort((a, b) => b.tokens - a.tokens),
    streak: { current, longest },
    busiest: busiestRow && busiestRow.tokens > 0 ? { day: busiestRow.day, tokens: busiestRow.tokens } : undefined,
    choices: { models: [...MODELS], agents: [...new Set(AGENTS)], projects: PROJECTS },
  };
}

export const SAMPLE_KINDS: readonly UsageKind[] = USAGE_KINDS;
