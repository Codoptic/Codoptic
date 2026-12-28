import type { AgentId } from '@/lib/agents/outside/types';
import { importedRows } from './import/rows';
import { startScan, scanBusy } from './import/scan';
import { SOURCES } from './import/sources';
import { enabledSources, sourceMeta } from './import/store';
import { choicesSince, dayOffset, emptyDay, summarise, today } from './ledger';
import type { UsageDay, UsageFilter, UsageReport } from './types';

/**
 * The usage of every agent on this Mac: what Codoptic recorded itself, plus what the other agents the person turned on wrote in their
 * own logs. A run Codoptic started is in both records; its session is noted as it starts, and left out of what is read from the log.
 */

/** A page read starts a fresh read of the logs when the last one is older than this. It never waits for it. */
export const STALE_AFTER_MS = 10 * 60_000;

export function refreshStale(now: number = Date.now()): boolean {
  if (scanBusy()) return false;
  const stale = enabledSources().filter((id) => now - (sourceMeta(id).lastScanAt ?? 0) >= STALE_AFTER_MS);
  return stale.length > 0 && startScan({ sources: stale }).started;
}

export function withImported(report: UsageReport): UsageReport {
  const enabled = enabledSources() as AgentId[];
  if (enabled.length === 0) return report;
  const filter: UsageFilter = report.filter;
  const from = dayOffset(today(), -(filter.days - 1));
  const all = importedRows({ from: dayOffset(today(), -364), to: today(), agents: enabled });
  const wanted = all.filter(
    (row) =>
      row.day >= from &&
      (!filter.model || row.model === filter.model) &&
      (!filter.agent || row.agent === filter.agent) &&
      (!filter.project || row.project === filter.project) &&
      (!filter.kind || filter.kind === 'elsewhere'),
  );
  const byDay = new Map<string, UsageDay>(report.days.map((day) => [day.day, { ...day, byKind: { ...day.byKind }, byModel: { ...day.byModel }, byAgent: { ...day.byAgent } }]));
  for (let offset = 0; offset < filter.days; offset++) if (!byDay.has(dayOffset(from, offset))) byDay.set(dayOffset(from, offset), emptyDay(dayOffset(from, offset)));
  const models = new Map(report.models.map((item) => [`${item.provider}\u0000${item.model}`, { ...item }]));
  const projects = new Map(report.projects.map((item) => [item.project, item.tokens]));
  const agents = new Map(report.agents.map((item) => [item.agent, item.tokens]));
  const guessed = new Set<string>(SOURCES.filter((source) => source.measure === 'estimate').map((source) => source.id));
  const estimatedAgents = new Map(report.agents.flatMap((item) => (item.estimatedTokens ? [[item.agent, item.estimatedTokens] as const] : [])));
  let tokens = 0;
  for (const row of wanted) {
    const day = byDay.get(row.day);
    if (!day) continue;
    const spent = row.input + row.output;
    tokens += spent;
    if (guessed.has(row.agent) && spent) {
      day.estimatedTokens = (day.estimatedTokens ?? 0) + spent;
      estimatedAgents.set(row.agent, (estimatedAgents.get(row.agent) ?? 0) + spent);
    }
    day.tokens += spent;
    day.inputTokens += row.input;
    day.outputTokens += row.output;
    day.cachedTokens += row.cacheRead;
    day.replies += row.replies;
    if (spent) {
      day.byKind.elsewhere = (day.byKind.elsewhere ?? 0) + spent;
      day.byModel[row.model] = (day.byModel[row.model] ?? 0) + spent;
      day.byAgent[row.agent] = (day.byAgent[row.agent] ?? 0) + spent;
      const key = `plan\u0000${row.model}`;
      const model = models.get(key) ?? { model: row.model, provider: 'plan', tokens: 0, usd: 0, replies: 0 };
      model.tokens += spent;
      model.replies += row.replies;
      models.set(key, model);
      if (row.project) projects.set(row.project, (projects.get(row.project) ?? 0) + spent);
      agents.set(row.agent, (agents.get(row.agent) ?? 0) + spent);
    }
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  const summary = summarise(days, report.totals.runs);
  const own = choicesSince(dayOffset(today(), -364));
  const unique = <T extends string>(values: T[]): T[] => [...new Set(values.filter(Boolean))].sort();
  return {
    ...report,
    days,
    totals: { ...summary.totals, estimatedShare: summary.totals.tokens ? (summary.totals.estimatedTokens ?? 0) / summary.totals.tokens : 0 },
    models: [...models.values()].sort((a, b) => b.tokens - a.tokens),
    projects: [...projects].map(([project, value]) => ({ project, tokens: value })).sort((a, b) => b.tokens - a.tokens),
    agents: [...agents]
      .map(([agent, value]) => ({ agent, tokens: value, ...(estimatedAgents.has(agent) ? { estimatedTokens: estimatedAgents.get(agent)! } : {}) }))
      .sort((a, b) => b.tokens - a.tokens),
    streak: summary.streak,
    busiest: summary.busiest,
    choices: {
      models: unique([...own.models, ...all.map((row) => row.model)]),
      agents: unique([...own.agents, ...all.map((row) => row.agent)]),
      projects: unique([...own.projects, ...all.map((row) => row.project)]),
    },
    elsewhere: { agents: enabled, tokens },
  };
}
