import { existsSync, mkdirSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentId } from '@/lib/agents/outside/types';
import { processShared } from '@/lib/processShared';
import type { UsageEntry, UsageFilter, UsageDay, UsageKind, UsageReport } from './types';

/**
 * The usage record: counts only, kept in a SQLite file of its own so the run store and its size cap are not involved. One row per
 * model reply or service use, and one rolled up by local day. Nothing here holds a message, a file name or code.
 */

/** Providers paid by a plan or run on this Mac: money is never shown for them, whatever a price says. */
const NO_MONEY = new Set(['freerouter', 'nvidia', 'local', 'plan', 'unknown']);
export const isPaidByKey = (provider: string): boolean => !NO_MONEY.has(provider);

/** Under vitest nothing is written unless a test folder is named, so no test touches the person's own record. */
export const usageEnabled = (): boolean => !process.env.VITEST || Boolean(process.env.CODOPTIC_STATE_DIR);
export const usageStateDir = (): string => process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
const usageFile = (): string => path.join(usageStateDir(), 'usage.sqlite');

const pad = (value: number) => String(value).padStart(2, '0');

/** The Mac's calendar day for a moment, as YYYY-MM-DD. It is stored with each row, so a later change of zone rewrites nothing. */
export function localDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const today = (): string => localDay(Date.now());

/** The day that is `delta` days from `day`, by the calendar (not by 24 hours, so a change of clocks does not skip one). */
export function dayOffset(day: string, delta: number): string {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  return localDay(new Date(year, month - 1, date + delta, 12).getTime());
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Same connection settings and forward-only migrations as lib/code-space/runtime/serverStore.ts. Add a step; never edit one that shipped.
const CONNECTION_PRAGMAS = 'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;';
const MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = [
  (db) => {
    db.exec(`
      CREATE TABLE usage_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        agent TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        project TEXT NOT NULL,
        run_id TEXT,
        session_id TEXT,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_tokens INTEGER,
        usd REAL NOT NULL,
        ms INTEGER,
        tools TEXT,
        estimated INTEGER NOT NULL,
        source TEXT NOT NULL,
        dedupe_key TEXT UNIQUE
      );
      CREATE INDEX usage_entries_by_day ON usage_entries (day);
      CREATE TABLE usage_days (
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        agent TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        project TEXT NOT NULL,
        replies INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        usd REAL NOT NULL,
        ms INTEGER NOT NULL,
        tool_calls INTEGER NOT NULL,
        estimated_replies INTEGER NOT NULL,
        PRIMARY KEY (day, kind, agent, provider, model, project)
      ) WITHOUT ROWID;
      CREATE TABLE usage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    `);
  },
];

// One connection and one queue for the whole process, whichever bundle asks: a page that reads also sees what a run has just queued.
const shared = processShared('analytics.ledger', () => ({ db: null as DatabaseSync | null, disabled: false, pending: [] as UsageEntry[], timer: null as ReturnType<typeof setTimeout> | null }));
const logged = new Set<string>();

function logOnce(where: string, error: unknown): void {
  if (logged.has(where)) return;
  logged.add(where);
  console.error(`[usage] ${where}`, error instanceof Error ? error.message : 'failed');
}

function migrate(conn: DatabaseSync): void {
  const version = Number((conn.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (version > MIGRATIONS.length) throw new Error('The usage record was written by a newer Codoptic.');
  for (let step = version; step < MIGRATIONS.length; step++) {
    conn.exec('BEGIN IMMEDIATE');
    try {
      const apply = MIGRATIONS[step];
      if (!apply) throw new Error('The usage record has no step for this version.');
      apply(conn);
      conn.exec(`PRAGMA user_version = ${step + 1}`);
      conn.exec('COMMIT');
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }
}

const isDamage = (error: unknown): boolean => /not a database|malformed|corrupt|quick_check/i.test(error instanceof Error ? error.message : '');

/** A damaged file is set aside under a new name and never deleted. */
function setAside(file: string): void {
  const aside = `${file}.corrupt-${Date.now()}`;
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(`${file}${suffix}`)) renameSync(`${file}${suffix}`, `${aside}${suffix}`);
}

function open(): DatabaseSync | null {
  if (shared.db) return shared.db;
  if (shared.disabled || !usageEnabled()) return null;
  const file = usageFile();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const conn = new DatabaseSync(file);
      try {
        conn.exec(CONNECTION_PRAGMAS);
        const check = conn.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
        if (check?.quick_check !== 'ok') throw new Error('usage database failed its check');
        migrate(conn);
      } catch (error) {
        conn.close();
        throw error;
      }
      shared.db = conn;
      return conn;
    } catch (error) {
      if (attempt === 0 && isDamage(error) && existsSync(file)) {
        setAside(file);
        continue;
      }
      logOnce('the usage record could not be opened; usage is not kept until Codoptic restarts', error);
      shared.disabled = true;
      return null;
    }
  }
  return null;
}

/** Stores a reply's usage. It queues the row and returns at once: a run never waits for the disk, and it never throws. */
export function recordUsage(entry: UsageEntry): void {
  try {
    if (!usageEnabled()) return;
    shared.pending.push(entry);
    shared.timer ??= setTimeout(() => {
      shared.timer = null;
      flushUsage();
    }, 0);
  } catch (error) {
    logOnce('a usage row was not queued', error);
  }
}

interface RowValues {
  at: number;
  day: string;
  kind: UsageKind;
  agent: AgentId;
  provider: string;
  model: string;
  project: string;
  runId: string | null;
  sessionId: string | null;
  input: number;
  output: number;
  cached: number | null;
  usd: number;
  ms: number;
  tools: string;
  estimated: number;
  source: 'live' | 'backfill';
  dedupeKey: string | null;
}

function valuesOf(entry: UsageEntry, source: 'live' | 'backfill', dedupeKey: string | null): RowValues {
  const tools = entry.tools ?? [];
  return {
    at: entry.at,
    day: localDay(entry.at),
    kind: entry.kind,
    agent: entry.agent,
    provider: entry.provider,
    model: entry.model || 'unknown',
    project: entry.project ?? '',
    runId: entry.runId ?? null,
    sessionId: entry.sessionId ?? null,
    input: Math.max(0, Math.round(entry.inputTokens)),
    output: Math.max(0, Math.round(entry.outputTokens)),
    cached: entry.cachedTokens === undefined ? null : Math.max(0, Math.round(entry.cachedTokens)),
    // A price is only ever kept for a provider paid by use; a plan or a local model never gets money here.
    usd: isPaidByKey(entry.provider) && Number.isFinite(entry.usd) && (entry.usd ?? 0) > 0 ? (entry.usd ?? 0) : 0,
    ms: Math.max(0, Math.round(entry.ms ?? 0)),
    tools: JSON.stringify(tools.slice(0, 50).map((name) => name.slice(0, 120))),
    estimated: entry.estimated ? 1 : 0,
    source,
    dedupeKey,
  };
}

/** Writes one row and adds it to its day. Returns false when the row was already there (a backfill key). */
function writeRow(conn: DatabaseSync, row: RowValues, tools: number): boolean {
  const inserted = conn
    .prepare(
      `INSERT OR IGNORE INTO usage_entries (at, day, kind, agent, provider, model, project, run_id, session_id, input_tokens, output_tokens,
        cached_tokens, usd, ms, tools, estimated, source, dedupe_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(row.at, row.day, row.kind, row.agent, row.provider, row.model, row.project, row.runId, row.sessionId, row.input, row.output, row.cached, row.usd, row.ms, row.tools, row.estimated, row.source, row.dedupeKey);
  if (Number(inserted.changes) === 0) return false;
  conn
    .prepare(
      `INSERT INTO usage_days (day, kind, agent, provider, model, project, replies, input_tokens, output_tokens, cached_tokens, usd, ms, tool_calls, estimated_replies)
       VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?,?)
       ON CONFLICT (day, kind, agent, provider, model, project) DO UPDATE SET
         replies = replies + 1,
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cached_tokens = cached_tokens + excluded.cached_tokens,
         usd = usd + excluded.usd,
         ms = ms + excluded.ms,
         tool_calls = tool_calls + excluded.tool_calls,
         estimated_replies = estimated_replies + excluded.estimated_replies`,
    )
    .run(row.day, row.kind, row.agent, row.provider, row.model, row.project, row.input, row.output, row.cached ?? 0, row.usd, row.ms, tools, row.estimated);
  return true;
}

/** Writes everything queued now. Reads call this first, so a page never shows less than was recorded. */
export function flushUsage(): void {
  if (!shared.pending.length) return;
  const batch = shared.pending;
  shared.pending = [];
  try {
    const conn = open();
    if (!conn) return;
    conn.exec('BEGIN IMMEDIATE');
    try {
      for (const entry of batch) writeRow(conn, valuesOf(entry, 'live', null), entry.tools?.length ?? 0);
      conn.exec('COMMIT');
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    logOnce('a usage batch was not written', error);
  }
}

/** Used by the backfill: a row keyed so that the same source is never added twice. */
export function storeBackfilled(entries: Array<{ key: string; entry: UsageEntry }>): number {
  const conn = open();
  if (!conn || !entries.length) return 0;
  let added = 0;
  conn.exec('BEGIN IMMEDIATE');
  try {
    for (const { key, entry } of entries) if (writeRow(conn, valuesOf(entry, 'backfill', key), entry.tools?.length ?? 0)) added++;
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
  return added;
}

export function getMeta(key: string): string | null {
  flushUsage();
  const conn = open();
  if (!conn) return null;
  const row = conn.prepare('SELECT value FROM usage_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  const conn = open();
  if (!conn) return;
  conn.prepare('INSERT INTO usage_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** Where a filter applies: the range of days, then whichever of model, agent, project and kind were chosen. */
function filterSql(filter: Pick<UsageFilter, 'days' | 'model' | 'agent' | 'project' | 'kind'>, from = dayOffset(today(), -(filter.days - 1))): { sql: string; params: Array<string | number> } {
  const clauses = ['day >= ?', 'day <= ?'];
  const params: Array<string | number> = [from, today()];
  if (filter.model) {
    clauses.push('model = ?');
    params.push(filter.model);
  }
  if (filter.agent) {
    clauses.push('agent = ?');
    params.push(filter.agent);
  }
  if (filter.project) {
    clauses.push('project = ?');
    params.push(filter.project);
  }
  if (filter.kind) {
    clauses.push('kind = ?');
    params.push(filter.kind);
  }
  return { sql: clauses.join(' AND '), params };
}

interface DayRow {
  day: string;
  kind: UsageKind;
  agent: AgentId;
  provider: string;
  model: string;
  project: string;
  replies: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  usd: number;
  ms: number;
  tool_calls: number;
  estimated_replies: number;
}

/** Tokens used in a range of days (both ends included), by model or by agent. Used for budgets. */
export function tokensBetween(fromDay: string, toDay: string, by: { model?: string; agent?: AgentId }): number {
  flushUsage();
  const conn = open();
  if (!conn) return 0;
  const clauses = ['day >= ?', 'day <= ?'];
  const params: Array<string> = [fromDay, toDay];
  if (by.model) {
    clauses.push('model = ?');
    params.push(by.model);
  }
  if (by.agent) {
    clauses.push('agent = ?');
    params.push(by.agent);
  }
  const row = conn.prepare(`SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage_days WHERE ${clauses.join(' AND ')}`).get(...params) as { tokens: number };
  return Number(row.tokens);
}

/** The part of `tokensBetween` that was counted from text. */
export function estimatedTokensBetween(fromDay: string, toDay: string, by: { model?: string; agent?: AgentId }): number {
  const conn = open();
  if (!conn) return 0;
  const clauses = ['day >= ?', 'day <= ?', 'estimated = 1'];
  const params: Array<string> = [fromDay, toDay];
  if (by.model) {
    clauses.push('model = ?');
    params.push(by.model);
  }
  if (by.agent) {
    clauses.push('agent = ?');
    params.push(by.agent);
  }
  const row = conn.prepare(`SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM usage_entries WHERE ${clauses.join(' AND ')}`).get(...params) as { tokens: number };
  return Number(row.tokens);
}

/** Every model, agent and project used in the last year, whatever the filter is now. */
export function choicesSince(day: string): UsageReport['choices'] {
  const conn = open();
  if (!conn) return { models: [], agents: [], projects: [] };
  const models = conn.prepare('SELECT DISTINCT model FROM usage_days WHERE day >= ? ORDER BY model').all(day) as Array<{ model: string }>;
  const agents = conn.prepare('SELECT DISTINCT agent FROM usage_days WHERE day >= ? ORDER BY agent').all(day) as Array<{ agent: AgentId }>;
  const projects = conn.prepare("SELECT DISTINCT project FROM usage_days WHERE day >= ? AND project <> '' ORDER BY project").all(day) as Array<{ project: string }>;
  return { models: models.map((row) => row.model), agents: agents.map((row) => row.agent), projects: projects.map((row) => row.project) };
}

export const emptyDay = (day: string): UsageDay => ({ day, tokens: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, usd: 0, replies: 0, toolCalls: 0, runs: 0, byKind: {}, byModel: {}, byAgent: {} });

/** Totals, the streak and the busiest day of a run of days, oldest first. */
export function summarise(days: UsageDay[], runsTotal: number) {
  const totals = days.reduce(
    (sum, day) => ({
      tokens: sum.tokens + day.tokens,
      inputTokens: sum.inputTokens + day.inputTokens,
      outputTokens: sum.outputTokens + day.outputTokens,
      cachedTokens: sum.cachedTokens + day.cachedTokens,
      usd: sum.usd + day.usd,
      replies: sum.replies + day.replies,
      toolCalls: sum.toolCalls + day.toolCalls,
      runs: sum.runs,
    }),
    { tokens: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, usd: 0, replies: 0, toolCalls: 0, runs: runsTotal },
  );
  const estimated = days.reduce((sum, day) => sum + (day.estimatedTokens ?? 0), 0);
  const active = days.map((day) => day.replies > 0);
  let current = 0;
  for (let index = active.length - 1; index >= 0 && active[index]; index--) current++;
  let longest = 0;
  let run = 0;
  for (const isActive of active) {
    run = isActive ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const busiest = days.reduce<UsageDay | null>((best, day) => (day.tokens > 0 && (!best || day.tokens > best.tokens) ? day : best), null);
  return {
    totals: { ...totals, activeDays: active.filter(Boolean).length, ...(estimated ? { estimatedTokens: estimated } : {}) },
    streak: { current, longest },
    busiest: busiest ? { day: busiest.day, tokens: busiest.tokens } : undefined,
  };
}

/** The numbers for the Analytics page: every day of the range (empty ones too), totals, breakdowns and the streak. */
export function usageReport(filter: UsageFilter): UsageReport {
  flushUsage();
  const conn = open();
  const range = dayOffset(today(), -(filter.days - 1));
  const where = filterSql(filter, range);
  const rows = conn
    ? (conn.prepare(`SELECT * FROM usage_days WHERE ${where.sql}`).all(...where.params) as unknown as DayRow[])
    : [];
  const runRows = conn
    ? (conn.prepare(`SELECT day, COUNT(DISTINCT run_id) AS runs FROM usage_entries WHERE ${where.sql} AND run_id IS NOT NULL GROUP BY day`).all(...where.params) as Array<{ day: string; runs: number }>)
    : [];
  const runsTotal = conn
    ? Number((conn.prepare(`SELECT COUNT(DISTINCT run_id) AS runs FROM usage_entries WHERE ${where.sql} AND run_id IS NOT NULL`).get(...where.params) as { runs: number }).runs)
    : 0;
  const toolRows = conn
    ? (conn.prepare(`SELECT tools FROM usage_entries WHERE ${where.sql} AND tools IS NOT NULL AND tools <> '[]'`).all(...where.params) as Array<{ tools: string }>)
    : [];

  const byDay = new Map<string, UsageDay>();
  for (let offset = 0; offset < filter.days; offset++) byDay.set(dayOffset(range, offset), emptyDay(dayOffset(range, offset)));
  const models = new Map<string, { model: string; provider: string; tokens: number; usd: number; replies: number }>();
  const projects = new Map<string, number>();
  const agents = new Map<AgentId, number>();
  for (const row of rows) {
    const day = byDay.get(row.day);
    if (!day) continue;
    const tokens = row.input_tokens + row.output_tokens;
    day.tokens += tokens;
    day.inputTokens += row.input_tokens;
    day.outputTokens += row.output_tokens;
    day.cachedTokens += row.cached_tokens;
    day.usd += row.usd;
    day.replies += row.replies;
    day.toolCalls += row.tool_calls;
    day.byKind[row.kind] = (day.byKind[row.kind] ?? 0) + tokens;
    day.byModel[row.model] = (day.byModel[row.model] ?? 0) + tokens;
    day.byAgent[row.agent] = (day.byAgent[row.agent] ?? 0) + tokens;
    const key = `${row.provider}\u0000${row.model}`;
    const model = models.get(key) ?? { model: row.model, provider: row.provider, tokens: 0, usd: 0, replies: 0 };
    model.tokens += tokens;
    model.usd += row.usd;
    model.replies += row.replies;
    models.set(key, model);
    if (row.project) projects.set(row.project, (projects.get(row.project) ?? 0) + tokens);
    agents.set(row.agent, (agents.get(row.agent) ?? 0) + tokens);
  }
  // The day rows only count estimated replies, so their tokens are added up from the replies themselves.
  const estimatedRows = conn
    ? (conn.prepare(`SELECT day, agent, SUM(input_tokens + output_tokens) AS tokens FROM usage_entries WHERE ${where.sql} AND estimated = 1 GROUP BY day, agent`).all(...where.params) as Array<{ day: string; agent: AgentId; tokens: number }>)
    : [];
  const estimatedAgents = new Map<AgentId, number>();
  for (const row of estimatedRows) {
    const day = byDay.get(row.day);
    const tokens = Number(row.tokens);
    if (!day || !tokens) continue;
    day.estimatedTokens = (day.estimatedTokens ?? 0) + tokens;
    estimatedAgents.set(row.agent, (estimatedAgents.get(row.agent) ?? 0) + tokens);
  }
  for (const row of runRows) {
    const day = byDay.get(row.day);
    if (day) day.runs = Number(row.runs);
  }
  const days = [...byDay.values()];
  for (const day of days) if (!day.replies) day.runs = 0;

  const tools = new Map<string, number>();
  for (const row of toolRows) {
    for (const name of JSON.parse(row.tools) as string[]) tools.set(name, (tools.get(name) ?? 0) + 1);
  }

  const summary = summarise(days, runsTotal);

  return {
    filter,
    days,
    totals: { ...summary.totals, estimatedShare: summary.totals.tokens ? (summary.totals.estimatedTokens ?? 0) / summary.totals.tokens : 0 },
    models: [...models.values()].sort((a, b) => b.tokens - a.tokens),
    tools: [...tools.entries()].map(([tool, calls]) => ({ tool, calls })).sort((a, b) => b.calls - a.calls),
    projects: [...projects.entries()].map(([project, tokens]) => ({ project, tokens })).sort((a, b) => b.tokens - a.tokens),
    agents: [...agents.entries()]
      .map(([agent, tokens]) => ({ agent, tokens, ...(estimatedAgents.has(agent) ? { estimatedTokens: estimatedAgents.get(agent)! } : {}) }))
      .sort((a, b) => b.tokens - a.tokens),
    streak: summary.streak,
    ...(summary.busiest ? { busiest: summary.busiest } : {}),
    choices: choicesSince(dayOffset(today(), -364)),
  };
}

export interface UsageRow {
  day: string;
  at: number;
  kind: UsageKind;
  agent: AgentId;
  provider: string;
  model: string;
  project: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number | null;
  usd: number;
  ms: number;
  tools: string[];
  estimated: boolean;
  source: string;
}

/**
 * Tokens of one project's replies in a range, split by the tag each reply was recorded under (its session field, which
 * Analytics does not count as runs). A reply with no tag is `tag: null`. Reads the same per-reply rows the day totals are
 * kept from, so the parts add up to the same figure as usageReport.
 */
export function usageTokensByTag(filter: { days: number; project: string }): Array<{ tag: string | null; tokens: number }> {
  flushUsage();
  const conn = open();
  if (!conn) return [];
  const from = dayOffset(today(), -(filter.days - 1));
  const rows = conn
    .prepare('SELECT session_id AS tag, SUM(input_tokens + output_tokens) AS tokens FROM usage_entries WHERE day >= ? AND day <= ? AND project = ? GROUP BY session_id')
    .all(from, today(), filter.project) as Array<{ tag: string | null; tokens: number | bigint }>;
  return rows.map((row) => ({ tag: row.tag ?? null, tokens: Number(row.tokens) }));
}

/** The rows behind a report, for export. No ids of runs or sessions: only names and counts. */
export function usageRows(filter: UsageFilter): UsageRow[] {
  flushUsage();
  const conn = open();
  if (!conn) return [];
  const where = filterSql(filter);
  const rows = conn
    .prepare(`SELECT day, at, kind, agent, provider, model, project, input_tokens, output_tokens, cached_tokens, usd, ms, tools, estimated, source FROM usage_entries WHERE ${where.sql} ORDER BY at`)
    .all(...where.params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    day: String(row.day),
    at: Number(row.at),
    kind: row.kind as UsageKind,
    agent: row.agent as AgentId,
    provider: String(row.provider),
    model: String(row.model),
    project: String(row.project),
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    cachedTokens: row.cached_tokens === null ? null : Number(row.cached_tokens),
    usd: Number(row.usd),
    ms: Number(row.ms),
    tools: JSON.parse(String(row.tools ?? '[]')) as string[],
    estimated: Number(row.estimated) === 1,
    source: String(row.source),
  }));
}

/**
 * Deletes the usage before a day (YYYY-MM-DD, that day not included). Only the caller asks, after the person confirms.
 * Returns null when the usage record is not open, so nothing was removed and the caller must say so.
 */
export function forgetUsageBefore(day: string): number | null {
  if (!DAY.test(day)) throw new Error('The day must be a date as YYYY-MM-DD.');
  flushUsage();
  const conn = open();
  if (!conn) return null;
  conn.exec('BEGIN IMMEDIATE');
  try {
    const entries = conn.prepare('DELETE FROM usage_entries WHERE day < ?').run(day);
    const days = conn.prepare('DELETE FROM usage_days WHERE day < ?').run(day);
    conn.exec('COMMIT');
    return Number(entries.changes) + Number(days.changes);
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

/** Test code only: closes the file and forgets what is queued, so a test starts with its own folder. */
export function resetUsageForTests(): void {
  shared.pending = [];
  if (shared.timer) clearTimeout(shared.timer);
  shared.timer = null;
  shared.db?.close();
  shared.db = null;
  shared.disabled = false;
  logged.clear();
}

/** Models used since a day, for the budget check. */
export function modelsUsedSince(day: string): string[] {
  flushUsage();
  const conn = open();
  if (!conn) return [];
  return (conn.prepare('SELECT DISTINCT model FROM usage_days WHERE day >= ? ORDER BY model').all(day) as Array<{ model: string }>).map((row) => row.model);
}
