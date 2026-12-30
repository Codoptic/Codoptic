/** One thing waiting for the person, as "Needs you" lists it. Plain words: who asks, what, and where to go. */

export type NeedGroup = 'waiting' | 'ready' | 'wrong';

export type NeedKind =
  | 'approval' | 'question' | 'tic_approval' | 'tic_question' | 'tic_private' | 'goal_waiting'
  | 'review' | 'plan' | 'merge' | 'report_plan' | 'review_ready' | 'delivery_ready' | 'delivery_break'
  | 'failed' | 'cut_off' | 'goal_stopped' | 'report_stopped' | 'review_failed'
  | 'queue_approval' | 'queue_conflict' | 'queue_held'
  | 'workflow_approval' | 'workflow_limit' | 'workflow_stopped';

export interface NeedItem {
  /** Stable key. A dismissed item is matched by it. */
  id: string;
  group: NeedGroup;
  kind: NeedKind;
  /** Who asks, in a few words: "Code agent in Codoptic", "Tic", "Research". */
  who: string;
  /** One line: what is asked or what happened. */
  what: string;
  /** When it started waiting, in ms. Newest first within a group. */
  since: number;
  /** When it last changed. A dismissed item returns only when this moves past the dismissal. */
  at: number;
  /** The Mac page that shows it at the exact spot. */
  href: string;
  /** The Code Space run or conversation it belongs to, so the phone can open it. One row per session and cause. */
  runId?: string;
  sessionId?: string;
  /** The Tic it belongs to, so the page opens that one. */
  ticId?: string;
  /** The review or audit it is about. */
  reviewId?: string;
  /** A saved workflow run that waits: Approve (naming the step whose command waits) or Resume, sent by its run id. */
  resume?: { approve?: string };
  /** Approve or decline in place. Only for a tool approval that the Mac or phone can answer here. */
  decide?: { toolCallId: string };
  /** Answers the person can give here, in place: a delivery yes or a fix. Each one is checked on the server. */
  answers?: { projectRoot: string; key: string; choices: Array<'review' | 'draft' | 'fix'> };
  /** The person can wave it away. */
  dismissable: boolean;
}

export interface NeedsYouView {
  groups: Record<NeedGroup, NeedItem[]>;
  count: number;
  /** Parts that could not be read this time, by name. The rest of the list is still shown. */
  unreadable: string[];
}
