/** What a tool of Tic's is: what it does (so the rules can judge it) and how to run it. */
import type { ToolSpec } from '@/lib/agent/providers/types';
import type { ActionKind } from './policy';
import type { AskedFor } from './asked';
import type { AppViewRef, Choices, ReplyTo, TicCard, TicFile, Via } from './types';
import type { OpenFigures } from '@/lib/documents/figureGate';
import type { GivenWords } from '@/lib/documents/givenFigures';
import type { TurnStream } from '@/lib/codesign/agent/loop';

export type { TicFile };

export interface ToolAction {
  kind: ActionKind;
  target?: string;
  toOwner?: boolean;
  /** For a reach: where the words go. See the rules (policy.ts). */
  sends?: 'search' | 'link' | 'words';
  /** A yes here never becomes a standing one. */
  once?: boolean;
  /** The person set this app tool to allow: a clean conversation may change without asking (policy.ts). */
  standing?: 'allow';
  /** What will happen, shown when the person is asked. */
  preview?: string;
  /** Said as the reason when asking, where the kind's own sentence would mislead. */
  why?: string;
  /** A mark of the thing judged, such as a button's fingerprint, handed back to run. */
  seen?: string;
  /** For a delete or move: what it acts on, so the person's own words can allow it without a second question (asked.ts). */
  asked?: AskedFor;
  /** A delete of a file Tic made in this same goal, unchanged since: it runs without asking (see file_delete). */
  madeHere?: boolean;
  /** An install (add_package, install_software): it may run free only when the person named it (asked.ts). */
  installs?: boolean;
}

export interface ToolOutcome {
  text: string;
  failed?: boolean;
  /** Set only when the send certainly did not leave. Gives its agreed count back; left out means it may have gone. */
  notSent?: boolean;
  private?: boolean;
  untrusted?: boolean;
  addresses?: string[];
  /** Files to show and send with this result: pictures, documents. Only files in Tic's folder are sent. */
  files?: TicFile[];
  /** The files may still be redrawn in this turn, so they are sent once, when the turn is over. */
  sendWhenDone?: boolean;
  /** Options to show under the reply this step belongs to. */
  choices?: Choices;
  /** Cards to show under the reply: see TicCard. */
  cards?: TicCard[];
  /** An app's view this result opens in the chat (components/chat/AppCard.tsx). The view is read by the card, never from this text. */
  appView?: AppViewRef;
  /** The figures a made document holds that the person never gave (none, once put right): the final answer says so once. */
  unsourced?: OpenFigures;
}

/** A task this Tic may hand on to another of the person's Tics. The flags come from the conversation, never from the model. */
export interface HandRequest {
  to: string;
  task: string;
  context?: string;
}

export interface ToolContext {
  /** What the person was shown a moment ago, as the tool marked it: it must still be that when the step runs. */
  seen?: string;
  ticId: string;
  via: Via;
  signal?: AbortSignal;
  /** The chat app the request came from, when it came from one: a job that ends tells that chat too. */
  replyTo?: ReplyTo;
  /** The conversation holds private data: whatever is stored from it must be marked so, by code and not by the model. */
  private?: boolean;
  /** The conversation holds words someone else wrote: what is noted from them stays marked as theirs. */
  untrusted?: boolean;
  /** The address this step opens was one a search or a page listed, as written (see publicRead.ts). */
  listed?: boolean;
  /** A private chat: nothing is remembered or learned from it, so memory tools refuse to write. */
  incognito?: boolean;
  /** The goal this turn belongs to, when it is one: a file made in it may be deleted later in the same goal (see file_delete). */
  goal?: string;
  /** Handing a task to another Tic. `chain` is the Tics that already hold this task, ending with this one. */
  handoff?: { chain: string[]; hand: (request: HandRequest) => Promise<ToolOutcome> };
  /** What the run was given (the person's words, and what the run read), for the figure check of a made document. */
  given?: () => GivenWords;
  /** The turn's own model as a stream, for a tool's claim check on what it makes (documents/claimGate.ts). Private when the chat is. */
  ask?: TurnStream;
}

export interface TicTool {
  spec: ToolSpec;
  /** An app's tool that is offered only after find_app_tools has loaded it for this conversation. */
  deferred?: boolean;
  describe(input: Record<string, unknown>): ToolAction;
  /** Used instead of describe when the tool has to look first, as a click does: what it would do depends on the page. */
  /** `facts.private` says whether the conversation holds private data. Left out, a tool must take the careful reading. */
  assess?(input: Record<string, unknown>, facts?: { private?: boolean }, scope?: { ticId?: string; goal?: string }): Promise<ToolAction>;
  /** A fuller preview for the person when the tool has to ask, such as the title behind an id. */
  detail?(input: Record<string, unknown>): Promise<string | undefined>;
  run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome>;
}

export const text = (value: unknown, max = 20_000): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', properties, required, additionalProperties: false });
