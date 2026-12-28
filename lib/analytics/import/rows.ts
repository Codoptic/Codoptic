import type { AgentId } from '@/lib/agents/outside/types';
import { NOT_OWN, importStore } from './store';

/** What the logs hold, added up by day, agent, model and project, without the sessions Codoptic ran itself. */
export interface ImportedRow {
  day: string;
  agent: AgentId;
  model: string;
  project: string;
  replies: number;
  input: number;
  output: number;
  cacheRead: number;
}

export function importedRows(range: { from: string; to: string; agents: AgentId[] }): ImportedRow[] {
  const conn = importStore();
  if (!conn || range.agents.length === 0) return [];
  const marks = range.agents.map(() => '?').join(',');
  const rows = conn
    .prepare(
      `SELECT day, agent, model, project, SUM(replies) AS replies, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cache_read) AS cache_read
       FROM import_rows WHERE day >= ? AND day <= ? AND agent IN (${marks}) AND ${NOT_OWN} GROUP BY day, agent, model, project`,
    )
    .all(range.from, range.to, ...range.agents) as Array<Record<string, string | number>>;
  return rows.map((row) => ({
    day: String(row.day),
    agent: row.agent as AgentId,
    model: String(row.model),
    project: String(row.project),
    replies: Number(row.replies),
    input: Number(row.input),
    output: Number(row.output),
    cacheRead: Number(row.cache_read),
  }));
}
