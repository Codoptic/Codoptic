/**
 * Other coding agents installed on this Mac, run by Codoptic. Codoptic starts the program as it is, in a folder it chooses, and
 * reads what it reports. The person signs in inside that program; its sign-in is never read, copied or passed on.
 *
 * An outside agent takes the place of Codoptic's own model loop and nothing else: the copy of the project, the record of what
 * changed, the checks, the review and undo work on whatever changed in the folder (run/outsideLoop.ts).
 */

/** The agents that speak the Agent Client Protocol: one adapter for all of them (acp.ts). */
export const ACP_AGENTS = ['cursor', 'grok', 'copilot', 'gemini', 'goose', 'kilo', 'kimi', 'qwen', 'cline', 'kiro', 'droid', 'auggie', 'vibe'] as const;
export type AcpAgentId = (typeof ACP_AGENTS)[number];
/** Every agent Codoptic knows by itself. Those the person added are `own:` and a name (ownAgents.ts). */
export const OUTSIDE_AGENTS = ['claude-code', 'codex', 'antigravity', 'opencode', ...ACP_AGENTS] as const;
export type OwnAgentId = `own:${string}`;
export type OutsideAgentId = (typeof OUTSIDE_AGENTS)[number] | OwnAgentId;
/** Who did a piece of work: Codoptic's own agent or one of the others. */
export type AgentId = 'codoptic' | OutsideAgentId;

const NAMES: Record<Exclude<AgentId, OwnAgentId>, string> = {
  codoptic: 'Codoptic', 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', cursor: 'Cursor', grok: 'Grok Build', copilot: 'GitHub Copilot',
  gemini: 'Gemini CLI', goose: 'Goose', kilo: 'Kilo Code', kimi: 'Kimi', qwen: 'Qwen Code', cline: 'Cline', kiro: 'Kiro', droid: 'Factory Droid', auggie: 'Augment', vibe: 'Mistral Vibe',
};

const OWN = /^own:([a-z0-9][a-z0-9-]{0,39})$/;

/** The value as an agent's id, or undefined when it is not one. */
export const asOutsideAgent = (value: unknown): OutsideAgentId | undefined => OUTSIDE_AGENTS.find((id) => id === value) ?? (typeof value === 'string' && OWN.test(value) ? (value as OwnAgentId) : undefined);

/** An agent the person added goes by the words of its id: "own:my-agent" is "My agent". */
export function agentName(id: AgentId): string {
  const own = OWN.exec(id)?.[1]?.replace(/-/g, ' ');
  return own ? own[0]!.toUpperCase() + own.slice(1) : NAMES[id as Exclude<AgentId, OwnAgentId>];
}

/** `full`: the program's own no-questions mode. `guarded`: its own sandboxed or automatic mode; what goes beyond that is asked. */
export type OutsideAccess = 'full' | 'guarded';

/** One window of a plan's allowance, as the program reports it. Never estimated. */
export interface AllowanceWindow {
  /** In words for the person: "5 hours", "Week". */
  name: string;
  /** 0 to 100. */
  usedPercent: number;
  /** When it starts again, in milliseconds. */
  resetsAt?: number;
}
export interface Allowance {
  /** The plan's name as reported, such as "Pro". */
  plan?: string;
  windows: AllowanceWindow[];
  /** Credit left, in the program's own words, such as "$12.40". */
  credit?: string;
  readAt: number;
}

/** What one reply used. A number the program does not give is left out, never guessed. */
export interface OutsideUsage {
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** The part of the input that came from a cache. */
  cachedTokens?: number;
  /** Only a cost the program itself reports as charged. */
  usd?: number;
}

export interface OutsideAsk {
  id: string;
  kind: 'permission' | 'question';
  title: string;
  /** The command, file or question itself. */
  detail?: string;
  options?: string[];
  /** Each question it asks at once, when there can be several. */
  questions?: Array<{ header?: string; question: string; options: Array<{ label: string; description?: string }>; allowMultiple?: boolean }>;
}

/** One item of a program's own plan or to-do list. Codoptic's list shows only done or not, so `in_progress` shows as open. */
export interface OutsideTodo {
  text: string;
  state: 'pending' | 'in_progress' | 'done';
}
const TODO_STATES: readonly string[] = ['pending', 'in_progress', 'done'];

/** The whole list, or undefined when any part of it does not read: a partial list is not shown, and the last whole one stays. */
export function todoList(value: unknown): OutsideTodo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: OutsideTodo[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return undefined;
    const { text, state } = item as Record<string, unknown>;
    if (typeof text !== 'string' || !text.trim() || typeof state !== 'string' || !TODO_STATES.includes(state)) return undefined;
    items.push({ text: text.trim(), state: state as OutsideTodo['state'] });
  }
  return items;
}

/** What a program reports while it works, the same for all of them. */
export type OutsideSignal =
  /** Its own name for the conversation, kept so a later run can go on with it. */
  | { type: 'session'; id: string }
  /** Its whole plan or to-do list as it stands now, each time it changes. */
  | { type: 'todos'; items: OutsideTodo[] }
  /** Words for the person. `newMessage` begins another message. */
  | { type: 'text'; text: string; newMessage?: boolean }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_start'; id: string; tool: string; input: Record<string, unknown> }
  | { type: 'tool_end'; id: string; output: string; failed: boolean }
  | { type: 'usage'; usage: OutsideUsage }
  | { type: 'allowance'; allowance: Allowance }
  | { type: 'ask'; ask: OutsideAsk };

export interface OutsideTurn {
  /** `done`: it finished its turn. `stopped`: interrupt() or the signal ended it. `failed`: the program or its provider gave up. */
  end: 'done' | 'stopped' | 'failed';
  /** Its last message, or why it failed, in words for the person. */
  text: string;
  /** Why it failed, when known: what Codoptic does next differs. */
  cause?: 'signed_out' | 'allowance_used' | 'outage' | 'other';
}

export interface OutsideSession {
  /** Sends a message and resolves when the turn is over. One at a time. */
  send(text: string): Promise<OutsideTurn>;
  /** A message while it works. `now`: it reads it during this turn. `next`: it cannot, so the caller sends it when the turn is over. */
  steer(text: string): Promise<'now' | 'next'>;
  /** Ends the turn; the conversation can go on. */
  interrupt(): Promise<void>;
  /** The person's answer to an ask. */
  answer(id: string, answer: { allow: boolean; text?: string }): Promise<void>;
  /** Ends the program and everything it started. Safe to call twice. */
  close(): Promise<void>;
}

export interface OutsideOpen {
  cwd: string;
  access: OutsideAccess;
  model?: string;
  effort?: 'low' | 'medium' | 'high';
  /** A conversation to go on with, from an earlier `session` signal. */
  resume?: string;
  /** Read only: it may look and answer, not change files. */
  readOnly?: boolean;
  signal?: AbortSignal;
  onSignal: (signal: OutsideSignal) => void;
}

export interface OutsideStatus {
  installed: boolean;
  version?: string;
  /** Null when the program has no way to tell. */
  signedIn: boolean | null;
  /** What the person runs to sign in, in the program itself. */
  signInCommand?: string;
  /** Why it cannot be used now, in words for the person. */
  problem?: string;
  /** It did not start, so nothing is known about a sign-in. */
  broken?: true;
}

export interface OutsideAgent {
  id: OutsideAgentId;
  name: string;
  status(): Promise<OutsideStatus>;
  models(): Promise<Array<{ id: string; name: string }>>;
  /** Null when the program does not report one. */
  allowance(): Promise<Allowance | null>;
  open(input: OutsideOpen): Promise<OutsideSession>;
}
