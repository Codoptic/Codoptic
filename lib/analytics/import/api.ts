import { z } from 'zod';
import type { AgentId } from '@/lib/agents/outside/types';
import { agentName } from '@/lib/agents/outside/types';
import { dayOffset, today, usageReport } from '../ledger';
import type { ImportAgentTotals, ImportDay, ImportReport, ImportSourceStatus } from '../types';
import { importHome, displayPath } from './home';
import { scanBusy, scanState, startScan } from './scan';
import { importStore, COUNTED, rowSpan, sourceMeta, turnOff, turnOn } from './store';
import { SOURCES, sourceById, sourceFolder, type SourceDefinition } from './sources';

/** The routes' shared logic: the state the screen shows, and the three things it can ask for. Counts only. */

export const OVERLAP_NOTE =
  'A run Codoptic starts in another agent is counted once, under Codoptic. Runs it started before 28 December 2026 may be counted twice.';

function statusOf(def: SourceDefinition): ImportSourceStatus {
  const meta = sourceMeta(def.id);
  const span = rowSpan(def.id);
  const availability = def.supported ? 'ready' : (def.unsupported ?? 'not_yet');
  return {
    id: def.id,
    name: def.name,
    folder: displayPath(sourceFolder(def)),
    availability,
    ...(def.supported ? {} : { reason: def.reason }),
    measure: def.supported ? def.measure : 'none',
    enabled: meta.enabled,
    rows: span.rows,
    ...(span.firstDay ? { firstDay: span.firstDay } : {}),
    ...(span.lastDay ? { lastDay: span.lastDay } : {}),
    scan: scanState(def.id),
  };
}

/** The state of every source, with the last scan's figures and what a scan is doing now. Never starts a scan. */
export function sourcesState(): { sources: ImportSourceStatus[]; busy: boolean; home: string } {
  return { sources: SOURCES.map((def) => statusOf(def)), busy: scanBusy(), home: displayPath(importHome()) };
}

/** Totals, models, projects and days across the imported sources for a range, plus what Codoptic recorded itself. */
export function importReport(days: number): ImportReport {
  const conn = importStore();
  const from = dayOffset(today(), -(days - 1));
  const to = today();
  const enabled = SOURCES.filter((def) => sourceMeta(def.id).enabled);
  const agents = enabled.map((def) => def.id as AgentId);
  const sources = sourcesState().sources;
  const empty: ImportReport = {
    generatedAt: Date.now(),
    range: { days, from, to },
    sources,
    agents: [],
    days: [],
    totals: { tokens: 0, sessions: 0, replies: 0, activeDays: 0 },
    ledger: { tokens: 0, agents: [] },
    combined: { tokens: 0, overlapNote: OVERLAP_NOTE },
  };
  if (!conn || agents.length === 0) {
    const ledger = ledgerPart(days);
    return { ...empty, ledger, combined: { tokens: ledger.tokens, overlapNote: OVERLAP_NOTE } };
  }

  const marks = agents.map(() => '?').join(',');
  const args = [from, to, ...agents];
  // Sessions are conversations: one that both Cursor and Grok Build hold a part of is Grok Build's. '' is a sub-agent with no known parent.
  const sessions = (held: string) => `COUNT(DISTINCT NULLIF(CASE WHEN agent = 'cursor' AND EXISTS (SELECT 1 FROM import_rows g WHERE g.agent = 'grok' AND g.session = import_rows.session AND ${held}) THEN '' ELSE session END, ''))`;
  const perAgent = conn
    .prepare(
      `SELECT agent, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cache_read) AS cache_read, SUM(cache_write) AS cache_write,
        SUM(replies) AS replies, ${sessions('g.day >= ? AND g.day <= ?')} AS sessions, COUNT(DISTINCT day) AS active_days
       FROM import_rows WHERE day >= ? AND day <= ? AND agent IN (${marks}) AND ${COUNTED} GROUP BY agent`,
    )
    .all(from, to, ...args) as Array<Record<string, number | string>>;
  const perModel = conn
    .prepare(`SELECT agent, model, SUM(input_tokens + output_tokens) AS tokens, SUM(replies) AS replies FROM import_rows WHERE day >= ? AND day <= ? AND agent IN (${marks}) AND ${COUNTED} GROUP BY agent, model ORDER BY tokens DESC`)
    .all(...args) as Array<Record<string, number | string>>;
  const perProject = conn
    .prepare(`SELECT agent, project, SUM(input_tokens + output_tokens) AS tokens, ${sessions('g.day >= ? AND g.day <= ?')} AS sessions FROM import_rows WHERE day >= ? AND day <= ? AND agent IN (${marks}) AND ${COUNTED} AND project <> '' GROUP BY agent, project ORDER BY tokens DESC`)
    .all(from, to, ...args) as Array<Record<string, number | string>>;
  const perDay = conn
    .prepare(`SELECT day, agent, SUM(input_tokens + output_tokens) AS tokens, ${sessions('g.day = import_rows.day')} AS sessions FROM import_rows WHERE day >= ? AND day <= ? AND agent IN (${marks}) AND ${COUNTED} GROUP BY day, agent`)
    .all(...args) as Array<Record<string, number | string>>;
  const overall = conn
    .prepare(`SELECT COUNT(DISTINCT day) AS active_days, COUNT(DISTINCT NULLIF(session, '')) AS sessions, SUM(replies) AS replies FROM import_rows WHERE day >= ? AND day <= ? AND agent IN (${marks}) AND ${COUNTED}`)
    .get(...args) as Record<string, number | null>;

  const agentRows: ImportAgentTotals[] = enabled.map((def) => {
    const row = perAgent.find((item) => item.agent === def.id);
    const input = Number(row?.input ?? 0);
    const output = Number(row?.output ?? 0);
    return {
      agent: def.id as AgentId,
      name: agentName(def.id as AgentId),
      measure: def.supported ? def.measure : 'none',
      tokens: input + output,
      input,
      output,
      cacheRead: Number(row?.cache_read ?? 0),
      cacheWrite: Number(row?.cache_write ?? 0),
      replies: Number(row?.replies ?? 0),
      sessions: Number(row?.sessions ?? 0),
      activeDays: Number(row?.active_days ?? 0),
      models: perModel
        .filter((item) => item.agent === def.id)
        .map((item) => ({ model: String(item.model), tokens: Number(item.tokens), replies: Number(item.replies) })),
      projects: perProject
        .filter((item) => item.agent === def.id)
        .slice(0, 20)
        .map((item) => ({ project: String(item.project), tokens: Number(item.tokens), sessions: Number(item.sessions) })),
    };
  });

  const byDay = new Map<string, ImportDay>();
  for (let offset = 0; offset < days; offset++) {
    const day = dayOffset(from, offset);
    byDay.set(day, { day, tokens: 0, sessions: 0, byAgent: {} });
  }
  for (const row of perDay) {
    const day = byDay.get(String(row.day));
    if (!day) continue;
    const agent = row.agent as AgentId;
    const tokens = Number(row.tokens);
    const sessions = Number(row.sessions);
    day.tokens += tokens;
    day.sessions += sessions;
    day.byAgent[agent] = { tokens, sessions };
  }

  const ledger = ledgerPart(days);
  const tokens = agentRows.reduce((sum, item) => sum + item.tokens, 0);
  return {
    generatedAt: Date.now(),
    range: { days, from, to },
    sources,
    agents: agentRows,
    days: [...byDay.values()],
    totals: { tokens, sessions: Number(overall.sessions ?? 0), replies: Number(overall.replies ?? 0), activeDays: Number(overall.active_days ?? 0) },
    ledger,
    combined: { tokens: tokens + ledger.tokens, overlapNote: OVERLAP_NOTE },
  };
}

function ledgerPart(days: number): ImportReport['ledger'] {
  const report = usageReport({ days });
  const estimated = report.totals.estimatedTokens;
  return { tokens: report.totals.tokens, ...(estimated ? { estimatedTokens: estimated } : {}), agents: report.agents.map((item) => ({ agent: item.agent, tokens: item.tokens })) };
}

const SourceId = z.enum(SOURCES.map((def) => def.id) as [string, ...string[]]);
export const SourceBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('enable'), source: SourceId }),
  z.strictObject({ action: z.literal('disable'), source: SourceId }),
  z.strictObject({ action: z.literal('rescan'), source: SourceId.optional(), full: z.boolean().optional() }),
]);

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refusal = (code: string, message: string, status: number) => json({ error: { code, message } }, status);

/** The three changes the screen can make. A source is off until the person turns it on; turning it off removes its numbers. */
export function changeSource(body: unknown): Response {
  const parsed = SourceBody.safeParse(body);
  if (!parsed.success) return refusal('bad_source_request', parsed.error.issues[0]?.message ?? 'Check the request and try again.', 400);
  const request = parsed.data;
  if (request.action === 'enable') {
    const def = sourceById(request.source);
    if (!def) return refusal('unknown_source', 'That agent is not known to Codoptic.', 400);
    if (!def.supported) return refusal('not_supported', def.reason ?? 'Codoptic cannot read this agent yet.', 409);
    turnOn(def.id, Date.now());
    const started = startScan({ sources: [def.id] });
    return json({ ...sourcesState(), started: started.started });
  }
  if (request.action === 'disable') {
    const def = sourceById(request.source);
    if (!def) return refusal('unknown_source', 'That agent is not known to Codoptic.', 400);
    const removed = turnOff(def.id);
    return json({ ...sourcesState(), removed });
  }
  if (request.source) {
    const def = sourceById(request.source);
    if (!def) return refusal('unknown_source', 'That agent is not known to Codoptic.', 400);
    if (!sourceMeta(def.id).enabled) return refusal('not_on', 'Turn this agent on before rescanning it.', 409);
  }
  const started = startScan({ sources: request.source ? [request.source] : undefined, full: request.full });
  return json({ ...sourcesState(), started: started.started });
}

/** The state and the report for the screen. Reads the record only: a scan is started by a change, never by a page. */
export function sourcesView(days: number) {
  return { ...sourcesState(), report: importReport(days) };
}
