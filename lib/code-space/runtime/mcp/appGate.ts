import type { AutonomyLevel } from '@/lib/code-space/domain';
import type { Permission, ToolKind } from '@/lib/plugins/types';

/** What the Plugins page says about one tool of an app on the person's list. */
export interface AppToolAnswer {
  permission: Permission;
  alwaysAsks: boolean;
  kind: ToolKind;
  /** True when the app is on the person's Plugins page. An 'allow' from anywhere else counts as 'ask'. */
  known: boolean;
}

/** One tool of an app on the person's list, as this run sees it. Tools of other servers have no rule and keep today's rule. */
export interface AppToolRule {
  server: string;
  tool: string;
  answer: AppToolAnswer | null;
  /** Off for the coding agent: the app is not started for a run, and its tools are refused if they are called anyway. */
  agentOn: boolean;
}

/**
 * today: the run's own rule decides, as before. run: no card. ask: a card, as today. ask_every_time: a card with no
 * "always allow", and no remembered rule lifts it. refuse: the call is stopped with the message.
 */
export type AppGateAction = 'today' | 'run' | 'ask' | 'ask_every_time' | 'refuse';

export interface AppGate {
  /** Asks at full access too (mail sent in the person's name). */
  always?: boolean;
  action: AppGateAction;
  reason: string;
  message?: string;
  refused?: 'mode' | 'needs_approval';
  recoverable?: boolean;
}

const TODAY: AppGate = { action: 'today', reason: 'Approval as set for this run.' };

/**
 * The permission of one app tool for this call. Pure: the caller passes the answer it read at the start of the run and the
 * run's autonomy; readOnlyMode is true in Plan and Ask, and for a helper that only reads. A helper passes its own autonomy, which is never wider than its parent's, so it gets the same rule or less.
 */
export function gateAppTool(rule: AppToolRule | undefined, autonomy: AutonomyLevel, signedOut: boolean, readOnlyMode = false): AppGate {
  if (!rule) return TODAY;
  const name = `mcp__${rule.server}__${rule.tool}`;
  if (signedOut) {
    return {
      action: 'refuse',
      reason: 'The app needs sign-in again.',
      message: `${rule.server} needs you to sign in again, so ${name} did not run. Do not retry it in this run; go on without it.`,
      recoverable: false,
    };
  }
  if (!rule.agentOn) {
    return {
      action: 'refuse',
      reason: 'The app is switched off for the coding agent.',
      message: `${rule.server} is switched off for the coding agent on the Plugins page, so ${name} did not run. Do not retry it.`,
      recoverable: false,
    };
  }
  // A missing answer is not a block and not an allow: it keeps today's rule, which asks.
  if (!rule.answer) return TODAY;
  const answer = rule.answer;
  if (answer.permission === 'block') {
    return {
      action: 'refuse',
      reason: 'The Plugins page blocks this tool.',
      message: `"${name}" is blocked on the Plugins page, so it is denied. Do not retry it.`,
      recoverable: false,
    };
  }
  // Review each change: an allowed read runs, and everything else is put to the person first. Plan and Ask only read.
  if (autonomy === 'suggest_only') {
    if (answer.kind === 'read') return answer.permission === 'allow' && answer.known ? { action: 'run', reason: 'Allowed on the Plugins page.' } : { action: 'ask', reason: 'The Plugins page asks before this app is read.' };
    if (readOnlyMode) {
      return {
        action: 'refuse',
        reason: 'Plan and Ask modes allow only reading.',
        refused: 'mode',
        message: `${name} changes things, and Plan and Ask modes allow only reading. Do not retry it here.`,
        recoverable: false,
      };
    }
    return answer.alwaysAsks ? { action: 'ask_every_time', reason: 'This tool always asks: it deletes for good or moves money.' } : { action: 'ask', reason: 'You review each change, so this asks first.' };
  }
  // Full access runs what it runs today: the owner's own choice, so nothing asks.
  if (autonomy === 'full_access_local') return { action: 'run', reason: 'Full access runs this without asking.' };
  if (answer.alwaysAsks) return { action: 'ask_every_time', reason: 'This tool always asks: it deletes for good or moves money.' };
  if (answer.permission === 'allow' && answer.known) return { action: 'run', reason: 'Allowed on the Plugins page.' };
  return TODAY;
}

/** What a built-in tool does for this call: its kind, and the text the card shows (recipients, subject, whole body). */
export interface BuiltinAction {
  kind: 'read' | 'change' | 'send' | 'delete' | 'buy';
  preview?: string;
  /** The person can't be asked about this call yet: why, and what the agent does first. */
  refuse?: string;
}

/**
 * The gate for a tool of Codoptic's own server (Code's Google). It has no Plugins page entry, so it gets its own rule here.
 * Reading what the person switched on never asks. Making or changing a file runs at full access and asks at suggest-only.
 * A send, a delete, a purchase or an invitation asks each time at every level: no remembered rule lifts it.
 */
export function gateBuiltinTool(name: string, action: BuiltinAction | undefined, autonomy: AutonomyLevel, readOnlyMode = false): AppGate {
  // A tool the server does not know is not run without a question.
  if (!action) return { action: 'ask_every_time', always: true, reason: 'This tool is not in Codoptic’s Google set, so it asks first.' };
  if (action.kind === 'read') return { action: 'run', reason: 'Reading what you switched on does not ask.' };
  if (readOnlyMode) {
    return {
      action: 'refuse',
      reason: 'Plan and Ask modes allow only reading.',
      refused: 'mode',
      message: `${name} changes things, and Plan and Ask modes allow only reading. Do not retry it here.`,
      recoverable: false,
    };
  }
  if (action.refuse) return { action: 'refuse', reason: action.refuse, message: action.refuse, recoverable: true };
  if (action.kind === 'send' || action.kind === 'delete' || action.kind === 'buy') {
    const reason = action.preview ?? 'This sends, deletes or buys something, so it asks each time.';
    return { action: 'ask_every_time', always: true, reason };
  }
  if (autonomy === 'suggest_only') return { action: 'ask', reason: action.preview ?? 'You review each change, so this asks first.' };
  return { action: 'run', reason: 'Making or changing a file you asked for does not ask.' };
}
