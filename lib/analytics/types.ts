import type { AgentId } from '@/lib/agents/outside/types';

/** Usage: counts only. No message, file name or code is ever kept here, so it can outlive the conversation it came from. */

export const USAGE_KINDS = ['chat', 'helper', 'check', 'diagram', 'research', 'search', 'picture', 'voice', 'other'] as const;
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
}

export interface UsageReport {
  filter: UsageFilter;
  /** Every day of the range, oldest first, empty ones included. */
  days: UsageDay[];
  totals: Omit<UsageDay, 'day' | 'byKind' | 'byModel' | 'byAgent'> & { activeDays: number; estimatedShare: number };
  models: Array<{ model: string; provider: string; tokens: number; usd: number; replies: number }>;
  tools: Array<{ tool: string; calls: number }>;
  projects: Array<{ project: string; tokens: number }>;
  agents: Array<{ agent: AgentId; tokens: number }>;
  /** Days in a row with any use: up to today, and the longest in the range. */
  streak: { current: number; longest: number };
  busiest?: { day: string; tokens: number };
  /** What the filters offer: everything used in the last year, whatever the filter is now. */
  choices: { models: string[]; agents: AgentId[]; projects: string[] };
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
  limit: number;
  /** When the span starts again, in milliseconds. */
  resetsAt: number;
}
