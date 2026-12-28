import type { AgentId } from '@/lib/agents/outside/types';

/** Usage: counts only. No message, file name or code is ever kept here, so it can outlive the conversation it came from. */

export const USAGE_KINDS = ['chat', 'helper', 'check', 'diagram', 'research', 'search', 'picture', 'voice', 'other', 'elsewhere'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

/** One model reply, or one use of a service. */
export interface UsageEntry {
  at: number;
  kind: UsageKind;
  agent: AgentId;
  provider: string;
  model: string;
  project?: string;
  runId?: string;
  sessionId?: string;
  inputTokens: number;
  outputTokens: number;
  /** The part of the input that came from a cache; undefined when the provider does not say. */
  cachedTokens?: number;
  /** Only for a provider paid by use: a cost it reported, or tokens at the price the person entered. Never for a plan. */
  usd?: number;
  /** Time the model took. */
  ms?: number;
  /** Names of the tools the reply called. */
  tools?: string[];
  /** The provider gave no figures, so the tokens were counted from the text. */
  estimated?: boolean;
}

export interface UsageFilter {
  /** Days back from today, today included. */
  days: number;
  model?: string;
  agent?: AgentId;
  project?: string;
  kind?: UsageKind;
  /** Only what Codoptic recorded. Without it, the other agents the person turned on are counted too. */
  scope?: 'own';
}

/** Tokens are input and output together. */
export interface UsageDay {
  /** YYYY-MM-DD in this Mac's time zone, as it was then. */
  day: string;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  usd: number;
  replies: number;
  toolCalls: number;
  runs: number;
  byKind: Partial<Record<UsageKind, number>>;
  byModel: Record<string, number>;
  byAgent: Partial<Record<AgentId, number>>;
  /** The part of `tokens` that was counted from text, not reported. Absent when none was. */
  estimatedTokens?: number;
}

export interface UsageReport {
  filter: UsageFilter;
  /** Every day of the range, oldest first, empty ones included. */
  days: UsageDay[];
  totals: Omit<UsageDay, 'day' | 'byKind' | 'byModel' | 'byAgent'> & { activeDays: number; estimatedShare: number };
  models: Array<{ model: string; provider: string; tokens: number; usd: number; replies: number }>;
  tools: Array<{ tool: string; calls: number }>;
  projects: Array<{ project: string; tokens: number }>;
  agents: Array<{ agent: AgentId; tokens: number; estimatedTokens?: number }>;
  /** Days in a row with any use: up to today, and the longest in the range. */
  streak: { current: number; longest: number };
  busiest?: { day: string; tokens: number };
  /** What the filters offer: everything used in the last year, whatever the filter is now. */
  choices: { models: string[]; agents: AgentId[]; projects: string[] };
  /** Present when other agents' logs are counted: which, and how many of the tokens in this range came from them. */
  elsewhere?: { agents: AgentId[]; tokens: number };
}

/** Limits in tokens. Undefined is no limit. */
export interface TokenLimits { day?: number; week?: number; month?: number }

export interface BudgetSettings {
  /** Off by default: nothing is counted against a limit until the person turns it on. */
  on: boolean;
  /** For every model without its own. */
  standard: TokenLimits;
  models: Record<string, TokenLimits>;
  agents: Partial<Record<AgentId, TokenLimits>>;
}

/** The person's own choice, 27 Dec 2026. */
export const STANDARD_LIMITS: Required<TokenLimits> = { day: 5_000_000_000, week: 10_000_000_000, month: 100_000_000_000 };

export interface BudgetUse {
  /** A model's id, or an agent's. */
  of: string;
  about: 'model' | 'agent';
  span: 'day' | 'week' | 'month';
  used: number;
  /** The part of `used` that was counted from text. Absent when none was. */
  estimated?: number;
  limit: number;
  /** When the span starts again, in milliseconds. */
  resetsAt: number;
}

/**
 * Other agents' own logs on this Mac, read only when the person turns a source on. Counts only: a day, an agent, a model, a project
 * folder name and a hashed session id. Never a message, prompt, file content or command.
 */
export const IMPORT_SOURCES = ['claude-code', 'codex', 'cursor', 'grok', 'gemini', 'opencode', 'antigravity'] as const;
export type ImportSourceId = (typeof IMPORT_SOURCES)[number];

/**
 * `tokens`: the log gives token counts. `estimate`: it gives none, so they are estimated from the length of the text.
 * `activity`: the log gives sessions and days only. `none`: nothing is read yet.
 */
export type ImportMeasure = 'tokens' | 'estimate' | 'activity' | 'none';

export interface ImportScanState {
  status: 'idle' | 'queued' | 'scanning';
  filesDone: number;
  filesTotal: number;
  startedAt?: number;
  lastScanAt?: number;
  lastScanMs?: number;
  /** Files read in the last scan, and files skipped because their size and time had not changed. */
  lastFilesRead?: number;
  lastFilesCached?: number;
  lastError?: string;
}

export interface ImportSourceStatus {
  id: ImportSourceId;
  name: string;
  /** The folder as the person sees it on this Mac, with the home folder as ~. */
  folder: string;
  /** `ready`: can be turned on. `not_found`: the folder has no logs here. `not_yet`: the format is not read yet. */
  availability: 'ready' | 'not_found' | 'not_yet';
  /** Why, in words for the person, when it cannot be turned on. */
  reason?: string;
  measure: ImportMeasure;
  enabled: boolean;
  /** Stored rows for this source (day, model and session counts). */
  rows: number;
  firstDay?: string;
  lastDay?: string;
  scan: ImportScanState;
}

export interface ImportAgentTotals {
  agent: AgentId;
  name: string;
  measure: ImportMeasure;
  /** Input and output together, as the rest of Analytics counts them. Input includes cache reads and writes. */
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  replies: number;
  sessions: number;
  activeDays: number;
  models: Array<{ model: string; tokens: number; replies: number }>;
  projects: Array<{ project: string; tokens: number; sessions: number }>;
}

export interface ImportDay {
  day: string;
  tokens: number;
  sessions: number;
  byAgent: Partial<Record<AgentId, { tokens: number; sessions: number }>>;
}

export interface ImportReport {
  generatedAt: number;
  range: { days: number; from: string; to: string };
  sources: ImportSourceStatus[];
  agents: ImportAgentTotals[];
  days: ImportDay[];
  /** Across the imported agents only. */
  totals: { tokens: number; sessions: number; replies: number; activeDays: number };
  /** What Codoptic recorded itself, including the runs of other agents it started. */
  ledger: { tokens: number; estimatedTokens?: number; agents: Array<{ agent: AgentId; tokens: number }> };
  /** Imported plus recorded. A run Codoptic started can be in both, so this can count it twice; the note says so. */
  combined: { tokens: number; overlapNote: string };
}
