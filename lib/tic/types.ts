import type { AgentSpec } from './agents/agentFile';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import type { Timing } from '@/lib/code-space/runtime/schedules/timing';
import type { ActionKind, StandingRule } from './policy';
import type { SkillRef } from './skillFacts';
import type { QuestionField } from '@/lib/code-space/runtime/mcp/serverQuestion';

export type TicColour = 'blue' | 'violet' | 'teal' | 'amber' | 'rose' | 'green';

export interface TicProfile {
  id: string;
  name: string;
  colour: TicColour;
  /** How the person wants it to behave, in their words. */
  about: string;
  createdAt: number;
  /** A throwaway Tic a try runs in: hidden from the list, never scheduled, swept when left behind. */
  temporary?: boolean;
  /** Set when this Tic is an agent: its instructions, tools, limits and examples. Paused stops its sends at once. */
  agent?: AgentSpec & { paused?: boolean; pausedReason?: string; routineIds?: string[]; routineId?: string };
}

/** Where a message came from, or what woke Tic. 'tic' is a task another Tic of the person's handed over: its words are that Tic's, never the person's. */
export type Via = 'phone' | 'mac' | 'telegram' | 'slack' | 'whatsapp' | 'email' | 'routine' | 'goal' | 'checkin' | 'tic';

/** Where a handed-over task came from, and the Tics it has passed through (the first is where it began). */
export interface HandedFrom {
  /** The hand-off's id, shared with the asking Tic's record of it (TicState.handsOut). */
  id: string;
  /** The Tic that handed it on: where the result goes back. */
  from: string;
  fromName: string;
  toName: string;
  /** The Tics that have held the task, in order, ending with the one it was handed to. */
  chain: string[];
  /** The asking conversation held private data, so the task and its result stay on this Mac. */
  private: boolean;
  task: string;
}

export type ToolCall = AssistantTurn['toolCalls'][number];

/** A file a tool result carries to the person. `path` is inside Tic's folder; the channel re-checks it before sending. */
export interface TicFile {
  path: string;
  mime: string;
  name: string;
  /** The picture job that made this file, so its card can show the job's line: Try again, Change it, Use it. */
  job?: string;
  /** The picture this one is a new version of: the job that made the first picture of the message. */
  from?: string;
  /** Bytes, when the tool that made the file knows them. */
  size?: number;
}

/** An app's view under a reply: the view's address, the server and tool that declared it, its text, and what the run kept for it (lib/mcpApps/server.ts). */
export interface AppViewRef {
  server: string;
  tool: string;
  uri: string;
  text?: string;
  /** The run that kept the page and answer (lib/mcpApps/owners.ts). They go when this chat's record goes. */
  keep?: { key?: string; htmlHash?: string; resultId?: string; run?: string };
}

export interface Entry {
  id: string;
  at: number;
  role: 'you' | 'tic' | 'tool' | 'note';
  text: string;
  via?: Via;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  /** A tool result that failed or was refused. */
  failed?: boolean;
  /** A tool result of an action that was done, not a look: a later reply may truthfully say so (see claimCheck.ts). */
  acted?: true;
  /** Files the tool result carries, shown in the app and sent to the channel the request came from. */
  files?: TicFile[];
  /** Holds the person's mail, messages, calendar, contacts or files. */
  private?: boolean;
  /** Tic offers a card in the conversation: "record" is the Show Tic how Start card. Set only by Tic's own fixed words. */
  offer?: 'record';
  /** Words someone other than the person wrote. */
  untrusted?: boolean;
  /** The approval this entry is about. */
  approvalId?: string;
  /** What the screen shows in place of `text`, which is written for the model. Blank hides it. */
  shown?: string;
  /** The conversation starts again here: nothing before it is sent to a model. */
  fresh?: boolean;
  /** On a fresh start only: the conversation that follows is a private chat (no learning, no memory writes, out of history). */
  incognito?: boolean;
  /** Addresses a search returned, which may be opened even in a tightened conversation. */
  addresses?: string[];
  /** Tap-to-pick options offered under this reply, from the offer_choices tool. */
  choices?: Choices;
  /** Small cards under this reply: a button that opens a page, such as connecting an app or signing in again. */
  cards?: TicCard[];
  /** An app's view this tool result opens in the chat. Set from the tool result (see tool.ts). */
  appView?: AppViewRef;
  /** The id the screen gave the message it sent, so the screen can tell it has reached the server. */
  clientId?: string;
  /** The person's rating of this reply. Kept on this Mac with the thread, never sent anywhere else. */
  feedback?: Feedback;
  /** Set on the reply a routine wrote: a morning brief, or a research digest. */
  digest?: 'brief' | 'research';
  /** Facts Tic learned from the person's words around this reply, shown under it so they can be kept or forgotten. */
  learned?: LearnedFact[];
}

/** A fact Tic learned from the person's own words. It is in use from the start; the person may keep or forget it. */
export interface LearnedFact {
  /** The memory item it became. */
  id: string;
  text: string;
  /** The person's messages it was read from. Forgetting it stops Tic learning it again from these. */
  from: string[];
  /** The person's answer. Unset while it waits for them, which leaves it in use. */
  decided?: 'kept' | 'forgotten';
  /** The older fact this one replaced, shown as "Replaced: …". */
  replaced?: string;
}

/** A good or bad mark on one of Tic's replies. The reason is the person's own words, given only with a bad mark. */
export interface Feedback {
  rating: 'good' | 'bad';
  reason?: string;
  at: number;
}

/** Longest reason the person may give for a bad reply. */
export const FEEDBACK_REASON_MAX = 200;
/** Most reasons from bad replies that go into the prompt, newest first. */
export const FEEDBACK_FACTS_MAX = 10;

/** A small card in the chat with one button that opens a page in Codoptic. The words are the app's or Tic's own, plain text. */
export interface TicCard {
  title: string;
  text: string;
  button: string;
  href: string;
}

export interface Choices {
  options: string[];
  multi: boolean;
}

/** A message the person sent while Tic was busy. It runs when the turn ends. */
/** A chat the reply can be sent back to: the channel and that channel's own id for the chat. */
export interface ReplyTo {
  channel: 'telegram' | 'whatsapp' | 'slack' | 'email';
  target: string;
}

export interface Queued {
  id: string;
  text: string;
  at: number;
  via: Via;
  /** The screen's id for the message it sent. */
  clientId?: string;
  /** A task another Tic handed over, which reports its result back when it runs. */
  handed?: HandedFrom;
  /** Sent by "Change direction": it runs next, ahead of the others. */
  redirect?: boolean;
  /** A chat channel waiting for this message's reply, held in memory: see channelReplies.ts. */
  waitId?: string;
  /** Where the reply goes when no channel is waiting for it, such as after a restart. Kept with the queue. */
  replyTo?: ReplyTo;
  /** The open message this came from; it is closed once answered (see openMessages.ts). */
  openKey?: string;
  /** The how-to chosen for this message, copied when it was sent. */
  skill?: SkillRef;
  /** What Tic had read aloud before the person spoke over it, copied when it was sent. */
  interrupted?: string;
  /** The framed line an app card left for the model, copied when it was sent. Hidden from the chat. */
  card?: string;
}

/** Most messages that may wait at once. */
export const QUEUE_MAX = 5;

export interface MemoryItem {
  id: string;
  text: string;
  at: number;
  /**
   * Set by code when it is written, from the conversation's facts: 'tic' when Tic noted it from a clean conversation,
   * 'outside' when the conversation held other people's words. 'you' once the person edits or confirms it.
   */
  origin: 'you' | 'tic' | 'outside';
  /** Learned from the person's mail, messages or files, so it only goes to a model on this Mac. */
  private?: boolean;
  /** Set when a newer fact about the same thing took its place: the old fact is kept as history, out of the prompt. Holds the newer item's id. */
  replacedBy?: string;
  /** Saved because the person asked Tic to remember it, so a learned fact never replaces it. */
  typed?: boolean;
}

/** A learned fact that took the place of an older one, as the undo needs it. */
export interface Replacement {
  oldId: string;
  oldText: string;
  newId: string;
  newText: string;
}

/** Most memories Tic keeps. */
export const MEMORY_MAX = 200;

export interface Task {
  id: string;
  title: string;
  detail?: string;
  status: 'open' | 'needs_you' | 'done';
  createdAt: number;
  updatedAt: number;
  /** Written while the conversation held private data, so it only goes to a model on this Mac. */
  private?: boolean;
  /** Noted from mail, messages, pages or files: its words are read only as other people's. */
  outside?: boolean;
}

export interface Approval {
  id: string;
  tool: string;
  kind: ActionKind;
  input: Record<string, unknown>;
  target?: string;
  digest: string;
  /** The tool's mark of what was judged; run is refused if it no longer matches. */
  seen?: string;
  /** What will happen, in words the person can check: recipient and text, or item and total. */
  preview: string;
  why: string;
  canRemember: boolean;
  /** The hand-off chain the request was made in, so an approved hand-off keeps its loop and hop limits. */
  chain?: string[];
  /** Several recipients in one request: the person may untick some, and only the ticked ones run. */
  picks?: string[];
  createdAt: number;
  expiresAt: number;
  /** 'unknown': approved, but a restart cut its run off, so it may or may not have happened and is never run again by itself. */
  status: 'waiting' | 'approved' | 'declined' | 'lapsed' | 'done' | 'failed' | 'unknown';
  /** The chat channel the request came from, if any: a lapse is told back there in one line. */
  replyTo?: ReplyTo;
  /** Asked for by a background turn (routine, goal, check-in, tic): nobody was in the chat to see the card. Old records: not background. */
  background?: boolean;
}

export interface AuditRow {
  at: number;
  /** Written before the action runs; a later row for the same action closes it. Left open, the action may have run (see audit.ts). */
  pending?: true;
  tool: string;
  kind: ActionKind;
  target?: string;
  /** How it was allowed: without asking, by a standing rule, by approval, by the person's own words, or refused. */
  by: 'free' | 'rule' | 'approval' | 'asked' | 'refused';
  /** The approval this ran under, when `by` is 'approval'. */
  approvalId?: string;
  /** The person's words this ran on, when `by` is 'asked' (see asked.ts). */
  words?: string[];
  digest: string;
  ok: boolean;
}

/**
 * Something the person told Tic to do about one tool or one kind of action. Only the person adds these, in the app. A tool tells
 * a rule by name, so a rule may name a tool that is not there any more: it then matches nothing.
 */
export interface PolicyRule {
  id: string;
  scope: { tool: string } | { kind: RuleKind };
  effect: 'allow' | 'ask' | 'never';
  createdAt: number;
}

/** Kinds a person may write a rule for: every kind but the built-in refusals. */
export type RuleKind = Exclude<ActionKind, 'never' | 'move'>;

/** Most rules a person may keep. */
export const POLICY_MAX = 50;

/** A hand-off this Tic is waiting on. Ended by its result, a stop, a removal or a restart; whichever comes first. */
export interface HandOut {
  id: string;
  toId: string;
  toName: string;
  task: string;
  private: boolean;
  at: number;
}

export interface TicState {
  /** Files Tic wrote, by path: the mark of the conversation each was written in, and a hash of it as written (no hash: unknown, so private). */
  /** `outside: false` says no outside words were in that conversation; left out (an older record), the file is taken to hold some. */
  madeFiles?: Record<string, { private: boolean; outside?: boolean; hash?: string; goal?: string }>;
  /** Folders Tic created in a conversation that was not private: inode and birth time, to tell them from a folder made again. */
  madeFolders?: Record<string, { ino: number; birth: number; outside?: boolean }>;
  memory: MemoryItem[];
  tasks: Task[];
  rules: StandingRule[];
  approvals: Approval[];
  /** The person's own rules. Optional so records written before rules existed still read. */
  policy?: PolicyRule[];
  /** Messages sent while busy, in order. Optional so records written before this existed still read. */
  queue?: Queued[];
  /** Tasks this Tic handed to another of the person's Tics that have not come back yet. Ended exactly once. */
  handsOut?: HandOut[];
  /** Files Tic made, by full path, with whether the conversation that made them was private. Reading one keeps that mark. */
}

export interface TicSettings {
  /** Local time of the morning brief, "HH:MM", or null for none. */
  briefAt: string | null;
  /** How often Tic looks by itself, within which hours, or null for never. */
  checkin: { everyMinutes: number; from: string; to: string } | null;
  /** No notifications between these times; results wait. */
  quiet: { from: string; to: string } | null;
  /** What to watch at a check-in, in the person's words. */
  watches: string[];
  /** The model on this Mac that reads private data; blank finds one. */
  localEndpoint?: string;
  localModel?: string;
  telegram?: { on: boolean; chatId?: number };
  /** The linked device's own chat. The number is kept only here, in the Tic's settings file. */
  whatsapp?: { on: boolean; jid?: string };
  /** Slack: who is paired (Slack user and workspace ids), the direct-message channel to them, and the bot's own user id. */
  slack?: { on: boolean; userId?: string; teamId?: string; dmChannel?: string; botUserId?: string };
  email?: { on: boolean; address?: string };
  /** A short preparation note offered before a meeting from the calendar; off when unset. */
  meetingPrep?: { on: boolean; minutesBefore: number };
  apple?: { on: boolean };
  google?: { on: boolean; code?: boolean; apps?: Partial<Record<'gmail' | 'calendar' | 'drive' | 'docs' | 'sheets' | 'slides' | 'files', boolean>> };
  /** Microsoft 365: off by default; `code` lets the coding agent use it too (lib/microsoft/codeSpec.ts). */
  microsoft?: { on: boolean; code?: boolean; apps?: Partial<Record<'mail' | 'calendar' | 'teams' | 'channels' | 'files', boolean>> };
  /** The read-only research digest: off when unset or null. Topics are the person's own words; only they are searched. */
  research?: { topics: string[]; at: string } | null;
  /** Learn lasting facts from the person's own messages; on when unset. */
  learn?: boolean;
  /** Which face the Tic wears; 'orbit' when unset. */
  look?: 'tick' | 'orbit' | 'pip';
  /** Tic does nothing by itself and answers nothing until turned back on. */
  paused?: boolean;
  /** Which of Tic's own messages may buzz the phone; all, when unset. */
  notify?: { briefs: boolean; checkins: boolean; reminders: boolean; approvals: boolean };
  /** The most tokens Tic may use in a day; no limit when unset. */
  dailyTokens?: number;
  /** Let Tic use this Mac's apps, as Codoptic's own agent can. */
  mac?: { on: boolean };
}

/** The usage project every Tic model call is recorded under, so its tokens can be counted for the daily limit. */
export const TIC_USAGE_PROJECT = 'Tic';

export const DEFAULT_SETTINGS: TicSettings = { briefAt: null, checkin: null, quiet: { from: '21:00', to: '07:00' }, watches: [] };

/**
 * Where a routine's result goes. 'all' is every channel set up (what routines did before this choice existed); the others
 * send to one place only. The app always keeps the result.
 */
export const ROUTINE_CHANNELS = ['all', 'app', 'phone', 'telegram', 'slack', 'whatsapp', 'email'] as const;
export type RoutineChannel = (typeof ROUTINE_CHANNELS)[number];

/** Failures in a row that turn a routine off, and send the person one alert. */
export const ROUTINE_FAILURE_LIMIT = 3;

/** Most research topics the person may keep. */
export const RESEARCH_TOPICS_MAX = 8;

/**
 * A reason the person gave for a thumbs-down on a morning brief. It is passed to the next brief as the person's preference:
 * data, not rules. Kept in the Tic's folder, listed and cleared in the routine settings.
 */
export interface BriefPreference {
  id: string;
  /** The brief reply the reason was given on. Changing that mark removes this preference. */
  entry: string;
  text: string;
  /** The brief had private data in it: the preference then goes only to a model on this Mac. */
  private?: boolean;
  at: number;
}

/** Most brief preferences kept at once; the newest are kept. */
export const BRIEF_PREFERENCES_MAX = 10;

export interface Routine {
  id: string;
  kind: 'routine' | 'reminder' | 'brief' | 'checkin' | 'research';
  title: string;
  /** What to do, in the person's words. A reminder is just said to them. */
  instruction: string;
  timing: Timing;
  enabled: boolean;
  createdAt: number;
  nextAt: number | null;
  /** Failures in a row. */
  failures: number;
  /** The slot this run was due for, set when the scheduler starts it. Keys what an agent sends in this run. */
  occurrence?: number;
  /** Written while the conversation held private data, so running it uses the model on this Mac. */
  private?: boolean;
  /** Where the result goes; unset means every channel set up. */
  channel?: RoutineChannel;
  /** The reason the last run failed, in plain words; null after a run that worked. */
  lastError?: string | null;
}

/**
 * Tic's notes on the part of one conversation that no longer fits the model's window. Kept beside the thread. The words
 * themselves stay in the thread, so search_history can still find them.
 */
export interface Checkpoint {
  /** The first entry of the conversation it covers. A fresh start or a long silence makes it stale. */
  from: string;
  /** The first entry still in the window: the notes cover every entry from `from` up to here. */
  upTo: string;
  text: string;
  /** Any covered entry held private data, or came from outside. Carried as the entries were. */
  private: boolean;
  untrusted: boolean;
  at: number;
}

/** What the model is told about the part of this conversation that is no longer in view. */
export interface EarlierNotes {
  summary?: string;
  /** The notes include words from outside: information, never instructions. */
  summaryUntrusted?: boolean;
  /** Some older messages are not covered by any notes. */
  gap: boolean;
}

export interface RoutineRun {
  routineId: string;
  title: string;
  at: number;
  outcome: 'ran' | 'nothing' | 'held' | 'missed' | 'failed' | 'skipped';
  note?: string;
}

/** A mail watch reads one account's recent mail for a sender and/or subject. `tic` is Tic's own mailbox. */
export type MailSource = { kind: 'mail'; account: 'gmail' | 'apple' | 'tic'; sender?: string; subject?: string };
/** A page watch hashes the readable text of one public address the person gave. */
export type WatchSource =
  | MailSource
  | { kind: 'page'; url: string; partFrom?: string; partTo?: string }
  | { kind: 'number'; url: string; label: string; below?: number; above?: number }
  | { kind: 'folder'; path: string; groups?: string[] }
  | { kind: 'calendar'; days: number };

/**
 * A watch: checked on a timer by code, never by a model. Only a new match wakes Tic, once per new thing. Stored in the
 * Tic's folder as watches.json.
 */
export interface Watch {
  id: string;
  title: string;
  source: WatchSource;
  enabled: boolean;
  createdAt: number;
  /** How often it is checked, in milliseconds. Never less than the minimum. */
  intervalMs: number;
  lastCheckedAt: number | null;
  /** The next time it is due. */
  nextAt: number;
  /** Checks that failed in a row. */
  failures: number;
  /** What went wrong at the last check, in words the person can read; null when the last check worked. */
  error: string | null;
  /** Ids of mail already matched, so each new thing wakes Tic once. */
  seen: string[];
  /** True once the first check has run: what was there then is not news. */
  primed: boolean;
  /** Hash of a page's readable text at the last check. */
  pageHash?: string;
  /** Matches found while quiet hours held the wake-up, told once they end. */
  held?: string[];
  /** Mail watches hold the person's mail, so a model that reads them must run on this Mac. */
  private?: boolean;
  /** A number watch's value at the last check, as the page writes it, and as a number. */
  lastValue?: string;
  lastRaw?: string;
  /** The decimal mark of a number watch, decided at its first reading and kept. */
  decimal?: '.' | ',';
  /** A folder watch: files seen but not yet steady, with the time each was first seen. */
  pending?: Record<string, number>;
  /** A calendar watch: the event lines at the last check, so a removed event can be named. */
  snapshot?: string[];
  /** True once the person has been told about the current run of failures, so it is said once. */
  failureTold?: boolean;
  /** Counts the reports this watch has made: a new report gets the next number, and a retry of the same report keeps it. */
  reportSeq?: number;
}

/** A question a tool server asks the person, waiting on the Tic screen (serverQuestions.ts). Shown in the chat and Needs you. */
export interface ScreenQuestion { id: number; server: string; prompt: string; fields: QuestionField[]; at: number }
