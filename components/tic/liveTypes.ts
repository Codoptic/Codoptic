import type { TicAction } from '@/lib/tic/api';
import type { TicView } from '@/lib/tic/service';
import type { Entry, Via } from '@/lib/tic/types';

// Declared here until lib/tic carries the same shapes. Each optional field may be missing from an older server.

/** One tool step of a reply being written. */
export interface LiveStep {
  id: string;
  tool: string;
  done: boolean;
  failed?: boolean;
  /** Words under a running step, such as what a server call waits for. Optional: an older server may not send it. */
  note?: string;
}

/** A reply while Tic is still writing it: the words so far, and its steps. */
export interface LiveTurn {
  turn: string;
  /** Who started the run. Optional: an older server may not send it. */
  via?: Via;
  text: string;
  steps: LiveStep[];
  startedAt: number;
  /** Why nothing is showing yet, in words for the person. */
  waiting?: string;
  /** Picture jobs the turn started: each shows its own line while it is made. */
  jobs?: string[];
}

/** A message sent while Tic was busy. It waits and can be taken back. */
export interface Queued {
  id: string;
  text: string;
  at: number;
  via: Via;
  /** The screen's id for the message it sent. */
  clientId?: string;
  /** Sent by Change direction: it runs next. */
  redirect?: boolean;
}

/** A past conversation, listed read only. */
export interface ConversationSummary {
  id: string;
  title: string;
  at: number;
  count: number;
}

/** Choices Tic offers on its reply. Gone once the person answers. */
export interface Choices {
  options: string[];
  multi: boolean;
}

/** `canSave` is set by the server on one of Tic's final replies that may be saved as a how-to. */
export type ChoiceEntry = Entry & { choices?: Choices; canSave?: boolean };

export type TicLiveView = Omit<TicView, 'entries'> & {
  entries: ChoiceEntry[];
  live?: LiveTurn | null;
  queued?: Queued[];
  conversations?: ConversationSummary[];
};

/** The stream's frames: a whole view, a piece of text, or the steps. */
export type StreamEvent =
  | { type: 'view'; view: TicLiveView }
  | { type: 'delta'; turn: string; at: number; text: string }
  | { type: 'step'; turn: string; live: LiveTurn | null };

/** Actions the screen sends: the ones in lib/tic/api, plus taking back a queued message. */
export type ChatAction = TicAction | { do: 'unqueue'; tic: string; id: string };
