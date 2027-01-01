/** One thing waiting for the person, as "Needs you" lists it. Plain words: who asks, what, and where to go. */

import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';

export type NeedGroup = 'waiting' | 'ready' | 'wrong';

export type NeedKind =
  | 'approval' | 'question' | 'tic_approval' | 'tic_question' | 'tic_private' | 'goal_waiting'
  | 'review' | 'plan' | 'merge' | 'report_plan' | 'review_ready' | 'delivery_ready' | 'delivery_break'
  | 'failed' | 'cut_off' | 'goal_stopped' | 'report_stopped' | 'review_failed'
  | 'queue_approval' | 'queue_conflict' | 'queue_held'
  | 'workflow_approval' | 'workflow_limit' | 'workflow_stopped'
  | 'share_comments';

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
  /** Approve or decline in place. Only for a tool approval that can be answered here. `fingerprint` is the mark of the arguments shown; the phone sends it back. */
  decide?: { toolCallId: string; fingerprint?: string };
  /** A risky approval: the phone offers Decline and See details, never a one-tap Approve. */
  risky?: boolean;
  /** A question about a folder (trust, a tool server). It belongs to no conversation, so the whole card is shown and answered in the list. On the Mac only. */
  card?: PendingToolApproval;
  /** One question with its options, answered in place by a pick or a typed answer. */
  ask?: { runId: string; questionId: string; question: string; several: boolean; options: string[] };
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
