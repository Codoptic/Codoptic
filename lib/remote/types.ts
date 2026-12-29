import type { MissionView } from '@/lib/code-space/runtime/goalStore';
import type { OutsideAgentId } from '@/lib/agents/outside/types';
import type { AttachedFile } from './attachmentLimits';
import type { WakeView } from '@/lib/code-space/runtime/wakes/store';
import type { AlertMessage } from '@/lib/alerts/message';
import type { RunState } from '@/lib/code-space/runtime/runIndex';

/** What the phone page is sent. Shared by the server and the page, so it imports only types. */

export interface NeedView {
  id: string;
  kind: 'approval' | 'question' | 'review' | 'plan' | 'interrupted';
  runId: string;
  /** The conversation the run belongs to, so the Mac can open it at the spot. */
  sessionId?: string;
  project: string;
  task: string;
  since: number;
  message: AlertMessage;
  toolCallId?: string;
  /** A tool server's question: what it asks and the fields to fill in. */
  form?: { server: string; message: string; fields: unknown[] };
  /** Approving asks for the passkey again. */
  critical?: boolean;
  /** "Allow this site for this run" is possible. */
  site?: string;
  /** This exact action can be allowed until the run ends. */
  forRun?: boolean;
  /** The rule "always" would save for this project. */
  rule?: string;
  /** Can only be done at the Mac. */
  atMac?: boolean;
  /** Something to do on the live screen, not a permission. */
  yours?: boolean;
  expiresAt?: number;
  questionId?: string;
  /** Every question the run waits on. */
  questions?: QuestionView[];
  several?: boolean;
}

/** A question of the agent's. All that wait are sent together, so they can be answered in any order and checked before they go. */
export interface QuestionView {
  id: string;
  header?: string;
  question: string;
  why?: string;
  several: boolean;
  options: Array<{ label: string; description?: string; recommended?: boolean }>;
  /** What was already answered by email or ntfy. It can still be changed. */
  answer?: string[];
}

export interface RunView {
  runId: string;
  sessionId: string;
  project: string;
  /** Names the project for its files, git and terminal. */
  projectId?: string;
  /** It works in its conversation's own copy of the project. */
  ownCopy?: boolean;
  /** It ended with a plan that can be read, sent back or built. */
  planReady?: boolean;
  /** It ended with work on its copy's branch that is not merged yet. */
  toMerge?: boolean;
  /** Its conversation is put away under Archived. */
  archived?: boolean;
  /** Its conversation is kept on top of the list. */
  pinned?: boolean;
  /** Messages sent while it works that it has not read yet. */
  queued?: Array<{ id: string; text: string }>;
  /** The conversation's name: the one the person gave it, or what it was first asked. */
  title: string;
  mode: string;
  state: RunState;
  /** It ended, but not all of its own checks passed. */
  needsLook?: boolean;
  note?: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  model?: string;
  /** Another agent on the Mac did the work. */
  agent?: OutsideAgentId;
  filesChanged?: number;
  turns: number;
  /** Tokens in and out, and the estimated cost in dollars (absent when the provider's rate is not known). */
  tokens: number;
  usd?: number;
  live: boolean;
  /** It sleeps, and this is what wakes it. */
  wake?: WakeView;
  /** Words sent now reach the agent, in this run or as the conversation's next one. */
  canSay: boolean;
  /** The conversation has runs before this one. */
  earlier?: boolean;
  /** It has a browser or an app on screen, to watch live. */
  screen?: boolean;
  /** The phone asked to hear when it finishes. */
  watching?: boolean;
}

/** One conversation, by its latest run. The phone lists these, as the Mac does. */
export interface SessionView {
  sessionId: string;
  /** Its latest run: opening the conversation opens this one, with the earlier ones above it. */
  runId: string;
  title: string;
  project: string;
  state: RunState;
  needsLook?: boolean;
  live: boolean;
  updatedAt: number;
  /** Put away under Archived. */
  archived?: boolean;
  pinned?: boolean;
  /** Another agent on the Mac did its latest run. */
  agent?: OutsideAgentId;
}

/** An earlier run of a conversation, read when the person scrolls up to it. */
export interface EarlierView { runId: string; items: FeedItem[]; /** There is one before it too. */ more: boolean }

/** Totals for runs that started today, from the most recent runs on this Mac. */
export interface TodayUsage { runs: number; turns: number; tokens: number; usd: number }

export interface HomeView { now: number; paused: boolean; /** Nothing asks for permission. `possible` is false when whoever set this Mac up limited it. `policy` is how phone runs treat edits. */ access: { full: boolean; possible: boolean; policy?: 'auto' | 'manual' }; needs: NeedView[]; sessions: SessionView[]; runs: RunView[]; today: TodayUsage; /** Which build of the app sent this. */ build?: string; /** The cursor for the next page of sessions, or null at the end. */ sessionsCursor?: string | null }

/** One line of what happened while the phone was away. */
export interface RecapLine { runId: string; at: number; tone: FeedTone; text: string }

export type FeedTone = 'plain' | 'good' | 'bad' | 'wait';
export interface FeedStep {
  id: string;
  label: string;
  state: 'running' | 'done' | 'failed';
  detail?: string;
  /** An Undo for this step's change (a memory saved), while the server still accepts it. */
  undo?: { token: string; label: string; expiresAt: number; path: string };
}
export interface FeedItem {
  id: string;
  at: number;
  kind: 'you' | 'agent' | 'steps' | 'file' | 'check' | 'note' | 'end';
  text: string;
  tone?: FeedTone;
  detail?: string;
  steps?: FeedStep[];
  added?: number;
  removed?: number;
  /** What was sent with a message of the person's. */
  files?: AttachedFile[];
  /** A picture the run took, named by its saved artifact. */
  shot?: string;
  /** Instructions sent with a short message: the agent reads them, the bubble shows only `text`. */
  note?: string;
  /** Suggested next messages a finished reply named. Pressing one only fills the message box. */
  followUps?: string[];
  /** The person's Good or Bad mark on a finished reply, stored as a run event. */
  mark?: { rating: 'good' | 'bad'; reason?: string };
}

/** A plan the person can comment on, step by step, or have built. */
export interface PlanView {
  text: string;
  version: number;
  steps: Array<{ index: number; title: string }>;
  versions: Array<{ version: number; at: number; asked?: string; changed?: string }>;
}
/** A session's own copy of the project. `into`: the branch it started from. `folder`: its folder is still there. */
export interface CopyView { branch: string; into?: string; folder: boolean; files: Array<{ path: string; added: number; removed: number }>; /** For the conflict screen and the merge queue on the phone. */ projectId?: string; sessionId?: string }
export interface PlanStep { id: string; text: string; done: boolean }
/** What the run works towards, when the person gave it a finish line. Times are in milliseconds of working time. */
export interface GoalProgress { condition: string; status: string; note?: string; maxMs: number; usedMs: number; checks: number; lastReason?: string; /** What the mission document holds. */ mission?: MissionView; at: number }
export interface PhoneSchedule { id: string; name: string; project: string; when: string; on: boolean; running: boolean; nextRunAt: number | null; lastRunAt?: number; lastResult?: string; lastRunId?: string }
export interface PhoneDiagram { id: string; name: string; createdAt: number; pages: string[] }
export type DiagramPicture = { svg: string; width: number; height: number } | { problem: string };
export interface FeedUpdate { runId: string; reset?: boolean; items: FeedItem[]; plan?: PlanStep[]; goal?: GoalProgress; nextRunId?: string }
export interface ChangedFile { path: string; added: number; removed: number; diff: string; deleted?: boolean; cut?: boolean; now?: 'changed' | 'undone' | 'partial' | 'moved_on'; hunks?: Array<{ id: string; header: string; on: boolean }> }
export interface ChangesView { files: ChangedFile[]; more: number; waiting: boolean }
export type ActResult = { ok: true; said: string; runId?: string; /** A side question's answer. */ answer?: string; /** The folder just made a project. */ project?: PhoneProject } | { ok: false; code: string; said: string };

/** A folder sessions can work in. `folder` is where it is, for telling two of the same name apart. */
export interface PhoneProject { id: string; name: string; folder: string }
/** A folder on the Mac. `path` is from the home folder. */
export interface FolderView { name: string; path: string; repo: boolean }
