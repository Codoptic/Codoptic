/**
 * What Tic may do without asking. Codoptic's Full Access does not reach here: Tic reads mail and messages that other
 * people write, and words in them must never be enough to send, buy or delete (decided 28 Dec 2026).
 *
 * The rule is about what an action does, declared by the tool, never about words found in the request. Two facts about
 * the conversation tighten it: it holds the person's private data, and it has read content someone else wrote.
 */
import { createHash } from 'node:crypto';
import type { PolicyRule } from './types';
import type { GrantCheck } from './agents/grants';
import { GRANTABLE_SEND_TOOLS } from './agents/sendScope';

export type ActionKind =
  /** Looks, and changes nothing anywhere. */
  | 'read'
  /** Tic's own lists: tasks and plain reminders. */
  | 'note'
  /** What Tic will carry into later conversations. */
  | 'remember'
  /** A routine that will act by itself later. */
  | 'routine'
  /** The person's own things on this Mac or in their accounts, where nobody else is told. */
  | 'change'
  /** Opens an address on the internet, which can carry data out in the address itself. */
  | 'reach'
  /** Goes to someone else: a message, a post, an invitation. */
  | 'send'
  /** Gives someone else access. */
  | 'share'
  | 'delete'
  /** Moves or renames many of the person's own files in one go. Always asks for one yes on the whole plan: no rule can lift it. */
  | 'move'
  | 'buy'
  /** Money transfers, trades, security settings, typing a password, card or ID number. */
  | 'never';

/** Every kind a person may write a rule for, in the order the rules page lists them. */
export const RULE_KINDS = ['read', 'note', 'remember', 'routine', 'change', 'reach', 'send', 'share', 'delete', 'buy'] as const;

export interface Action {
  tool: string;
  kind: ActionKind;
  input: unknown;
  /** Who or what it acts on, as the tool reads it from its input: a recipient, a site, a folder. */
  target?: string;
  /** Sent only to the person themself. */
  toOwner?: boolean;
  /**
   * For a reach, where the words go: only to the search service, to an address read off a page rather than written by the
   * model, or typed into a site. Left out, it is an address the model wrote.
   */
  sends?: 'search' | 'link' | 'words';
  /** One yes is for this once: the target is too broad to stand for later ones, as a button press on a whole site is. */
  once?: boolean;
  /**
   * The person set this tool to allow in its app. It lifts a send question the way an allow rule does: in a clean conversation, or when
   * the change is in the person's own words (`ownWords`), never in a hand-over, and never for a buy, a move, a delete or a once action.
   */
  standing?: 'allow';
  /** Every word this change would write is in the person's current request (ownWords.ts), so nothing read elsewhere is carried by it. */
  ownWords?: boolean;
  /** A reach that installs software or packages (add_package, install_software): it may run free only when the person named it. */
  installs?: boolean;
}

export interface ThreadFacts {
  /** It holds the person's mail, messages, calendar, contacts or files. */
  private: boolean;
  /** It has read words that someone else wrote: mail, a message, a web page, a shared file. */
  untrusted: boolean;
  /** The conversation is a task another Tic handed over: its words are that Tic's, so it asks before it changes anything. */
  handed?: boolean;
  /** Addresses the person typed or a search returned, which may be opened even so. */
  knownAddresses?: ReadonlySet<string>;
  /** Addresses a search or a page listed, as written: the model did not put them together. */
  offeredAddresses?: ReadonlySet<string>;
}

/** A routine the person allowed once: this tool, on this target. */
export interface StandingRule {
  tool: string;
  target: string;
  createdAt: number;
}

/** `by: 'grant'` marks a send that an agreed grant lifted from a question; every other allow is the person's own yes or a rule. */
/**
 * What lifts a built-in question for one action, decided outside this file: `asked` when the person named it in their own words
 * (asked.ts), `made` when Tic made the file in this same goal and nobody changed it since (a delete only).
 */
export interface Lift {
  by: 'asked' | 'made';
}

export type Verdict = { verdict: 'allow'; by?: 'grant' | 'asked' | 'made' } | { verdict: 'ask'; why: string; canRemember: boolean } | { verdict: 'refuse'; why: string };

const ALLOW: Verdict = { verdict: 'allow' };
const ask = (why: string, canRemember = false): Verdict => ({ verdict: 'ask', why, canRemember });

const READ_SOMEONE_ELSE = 'This conversation has read something someone else wrote';

/** The built-in judgement, before the person's own rules. Their order is kept: a planted line cannot move anything up it. */
function builtIn(action: Action, thread: ThreadFacts, rules: readonly StandingRule[]): Verdict {
  const { kind, target, toOwner } = action;
  if (kind === 'read' || kind === 'note') return ALLOW;
  // A task another Tic handed over is not the person's words: its changes wait for the person.
  if (kind === 'change') return thread.handed ? ask('This was handed over by another Tic, so check it first.') : ALLOW;
  if (kind === 'reach') {
    // Nothing private to carry out and nobody else's words asking for it.
    if (!thread.private && !thread.untrusted) return ALLOW;
    // A search goes to the search service, not to whoever wrote what was read.
    if (action.sends === 'search' && !thread.private) return ALLOW;
    if (action.sends !== 'words' && target && thread.knownAddresses?.has(target)) return ALLOW;
    // After outside words, an address is free only if it was found as written: one the model put together may carry something out.
    if (!thread.private && action.sends !== 'words' && (action.sends === 'link' || (target && thread.offeredAddresses?.has(asAddress(target))))) return ALLOW;
    if (!thread.private) return ask(`${READ_SOMEONE_ELSE}, so check what would be sent before it goes.`);
    return ask(thread.untrusted
      ? `${READ_SOMEONE_ELSE} and holds your private data, and opening a new address could carry it out.`
      : 'This conversation holds your private data, and this sends words off your Mac.');
  }
  if (kind === 'remember') return thread.untrusted ? ask(`${READ_SOMEONE_ELSE}, so check what Tic is about to remember.`) : ALLOW;
  if (kind === 'routine') return thread.untrusted ? ask(`${READ_SOMEONE_ELSE}, so check this routine before it runs by itself.`) : ALLOW;
  if (kind === 'move') return ask('This moves or renames your files.');
  if (kind === 'buy') return ask('This spends your money.');
  if (kind === 'delete') return ask('This deletes something.');
  // send and share
  if (toOwner && kind === 'send') return ALLOW;
  // A rule covers the people it names and no one else, whatever a tool reports as its target.
  const allowed = !action.once && target !== undefined && rules.some((rule) => rule.tool === action.tool && rule.target === target)
    && addressesIn(action.input).every((address) => target.toLowerCase().includes(address));
  // A standing rule was given for a routine the person knew. Once outside words are in play, the content may not be theirs.
  if (allowed && !thread.untrusted) return ALLOW;
  const why = action.tool === 'browse_click' || action.tool === 'browse_fill' ? 'This acts on a website, and may send or change something there.'
    : action.tool === 'agree_agent' ? agreementWhy(action.input)
    : kind === 'send' ? 'This goes to someone else.' : 'This gives someone else access.';
  return ask(thread.untrusted ? `${why} ${READ_SOMEONE_ELSE}, so check the content too.` : why, target !== undefined && !thread.untrusted && !action.once);
}

export const NEVER_WORDS = 'Tic never moves money, trades, changes security settings or types a password, card or ID number.';

/**
 * The verdict for one action. Order: the built-in refusals; then the person's "never" rule (refuse, no card); then the
 * built-in judgement; then the person's "ask" rule, which can only add a question; then an "allow" rule, which lifts a
 * built-in question only when the conversation has no outside words and no private data, and never for a once action.
 */
export function decide(action: Action, thread: ThreadFacts, rules: readonly StandingRule[] = [], policy: readonly PolicyRule[] = [], grant?: GrantCheck, lift?: Lift): Verdict {
  if (action.kind === 'never') return { verdict: 'refuse', why: NEVER_WORDS };
  const effect = effectFor(action, policy);
  if (effect === 'never') return { verdict: 'refuse', why: 'You told Tic never to do this. Change it under Rules in Settings.' };
  const base = builtIn(action, thread, rules);
  if (effect === 'ask' && base.verdict === 'allow') return ask('You asked Tic to check this first.');
  // A purchase needs the person's yes every time, so no rule of theirs can lift it.
  if (effect === 'allow' && base.verdict === 'ask' && action.kind !== 'buy' && action.kind !== 'move' && !action.once && !thread.private && !thread.untrusted) return ALLOW;
  // The person's own yes for this app tool: the same lift as an allow rule, and also for a change in the person's own words; never in a hand-over.
  if (action.standing === 'allow' && base.verdict === 'ask' && action.kind === 'send' && !action.once && !thread.handed && (action.ownWords || (!thread.private && !thread.untrusted))) return ALLOW;
  // An agreed grant lifts only a send question, and only for a named recipient on a clean conversation. Nothing else changes.
  if (base.verdict === 'ask' && effect !== 'ask' && grantLifts(action, thread, grant)) return { verdict: 'allow', by: 'grant' };
  // A delete or move the person named in their own words, or a file Tic made in this goal, runs without a second question.
  if (base.verdict === 'ask' && effect !== 'ask' && lift && liftable(action, thread, lift)) return { verdict: 'allow', by: lift.by };
  // An install never runs on Tic's own judgement: it runs only when the person named it and nothing outside is in view.
  if (action.installs && base.verdict !== 'refuse' && effect !== 'ask') {
    return lift && liftable(action, thread, lift) ? { verdict: 'allow', by: lift.by } : ask('This installs software from the internet, so it needs your yes.');
  }
  return base;
}

/** Only deletes, moves and installs can be lifted, never a hand-over, and a file Tic made lifts only a delete. */
function liftable(action: Action, thread: ThreadFacts, lift: Lift): boolean {
  if (thread.handed) return false;
  if (lift.by === 'made') return action.kind === 'delete';
  if (action.installs) return action.kind === 'reach' && lift.by === 'asked' && !thread.untrusted;
  return action.kind === 'delete' || action.kind === 'move';
}

/** A grant covers one send that is not to the person, not once-only, not from a hand-over, and not in a conversation with private or outside words. */
function grantLifts(action: Action, thread: ThreadFacts, grant: GrantCheck | undefined): boolean {
  return grant?.covers === true && action.kind === 'send' && GRANTABLE_SEND_TOOLS.has(action.tool) && !action.toOwner && !action.once && !thread.handed && !thread.private && !thread.untrusted;
}

/** A rule for the tool itself beats a rule for its kind. Only one rule can cover a tool, and one a kind. */
export function effectFor(action: Pick<Action, 'tool' | 'kind'>, policy: readonly PolicyRule[]): PolicyRule['effect'] | undefined {
  const byTool = policy.find((rule) => 'tool' in rule.scope && rule.scope.tool === action.tool);
  if (byTool) return byTool.effect;
  return policy.find((rule) => 'kind' in rule.scope && rule.scope.kind === action.kind)?.effect;
}

/** One spelling for an address, so a trailing slash or capital in the host is not a different one. */
export function asAddress(value: string): string {
  const bare = value.replace(/[.,;:!?]+$/, '');
  try {
    return new URL(bare).href;
  } catch {
    return bare;
  }
}

/** Every email address written anywhere in a request, lower-cased. */
export function addressesIn(input: unknown): string[] {
  return [...new Set((JSON.stringify(input ?? null).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []).map((address) => address.toLowerCase()))];
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
}

/** An approval is for one tool with exactly these arguments: change a recipient or a word and it no longer counts. */
export function actionDigest(tool: string, input: unknown): string {
  return createHash('sha256').update(`${tool}\n${stable(input)}`).digest('hex');
}

/** Silence means no: an unanswered request lapses. */
export const APPROVAL_LASTS_MS = 30 * 60_000;
/** What a routine asked while the person was away waits longer. */
export const ROUTINE_APPROVAL_LASTS_MS = 24 * 3_600_000;

/**
 * What the yes card adds to its first line. The people, the daily count and the last day are already there, so this says
 * only what the agreement does not cover by itself: it asks again when outside or private words are in the conversation.
 */
export function agreementWhy(input: unknown): string {
  const data = (input && typeof input === 'object' ? input : {}) as { people?: unknown };
  const people = Array.isArray(data.people) ? data.people.filter((item): item is string => typeof item === 'string') : [];
  if (!people.length) return 'It may not email anyone until you name who.';
  return 'Each email is checked against this agreement. An email asks you again if this conversation has words from outside or your private data.';
}
