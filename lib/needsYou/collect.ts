import { workflowNeeds } from './workflowItems';
import { deliveryNeeds } from '@/lib/code-space/runtime/delivery/needs';
import { createHash } from 'node:crypto';
import { toolWords } from '@/components/tic/labels';
import { listReviews, type CodeReview } from '@/lib/code-space/runtime/codeReview';
import { listGoals } from '@/lib/code-space/runtime/goalStore';
import { getParkedToolCall, listAllParkedToolCalls, listParkedToolCalls, type ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { folderQuestion } from '@/lib/code-space/approvalKinds';
import { reduceToolApprovals } from '@/lib/code-space/toolApprovals';
import { allRunRecords, hasEnded, listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { askingNeedItem, roundAskingFor } from '@/lib/improve/asking';
import { home, isLive } from '@/lib/remote/inbox';
import { listRecords } from '@/lib/research/store';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { shareCommentNeeds } from '@/lib/share/needs';
import { ticView } from '@/lib/tic/api';
import { listTics } from '@/lib/tic/store';
import { approvalFields, questionAsk } from './phoneFields';
import { dismissedMap, isDismissed } from './dismissed';
import { mergeNeeds } from './mergeItems';
import type { NeedGroup, NeedItem, NeedsYouView } from './types';

/**
 * Everything waiting for the person, across Code Space runs and goals, Tic, research, and reviews and audits. Built on the same
 * sources as the phone's home view and the Tic and research screens, so an item answered anywhere else drops out on the next
 * look. Plain words only: who asks, what, and where to open it. A source that cannot be read is named, and the rest still show.
 */

/** A run, review or audit that ended longer ago than this is history, not something to look at. */
export const FAILED_MS = 3 * 24 * 60 * 60_000;
const GROUPS: NeedGroup[] = ['waiting', 'ready', 'wrong'];
/** The Code runs part is rebuilt only when a run, an approval or a live run changed, and at least this often. */
export const CODE_CACHE_MS = 30_000;
let codeMemo: { key: string; at: number; items: NeedItem[] } | null = null;

/** What the person can act on directly: a request that is waiting wins over a goal, and a goal over a run. */
const asks = (item: NeedItem) => item.kind === 'approval' || item.kind === 'question' || item.kind === 'tic_approval' || item.kind === 'tic_question';
const isGoal = (item: NeedItem) => item.kind === 'goal_waiting' || item.kind === 'goal_stopped';

/**
 * One row per session and cause. A session with a request waiting shows those and nothing about its goal or runs. Otherwise a
 * session shows its goal once, and a run that went wrong is left out when its goal already shows. Approvals and questions are
 * never merged: each is a request of its own.
 */
export function oneRowPerCause(items: readonly NeedItem[]): NeedItem[] {
  const askingSessions = new Set(items.filter((item) => asks(item) && item.sessionId).map((item) => item.sessionId));
  const kept = items.filter((item) => !item.sessionId || asks(item) || !askingSessions.has(item.sessionId));
  // A session has one goal row: the newest.
  const goals = new Map<string, NeedItem>();
  for (const item of kept) if (isGoal(item) && item.sessionId && (!goals.get(item.sessionId) || item.since > goals.get(item.sessionId)!.since)) goals.set(item.sessionId, item);
  return kept.filter((item) => {
    if (isGoal(item)) return !item.sessionId || goals.get(item.sessionId) === item;
    // A run's row goes when its session's goal already shows the same trouble.
    return !(item.sessionId && goals.has(item.sessionId) && item.group === 'wrong');
  });
}

/** Sorts newest first and splits into the three groups. Dismissed items are left out unless something new happened to them. */
export function groupNeeds(items: readonly NeedItem[], dismissed: Record<string, number> = {}): NeedsYouView {
  const groups: Record<NeedGroup, NeedItem[]> = { waiting: [], ready: [], wrong: [] };
  for (const item of oneRowPerCause(items)) if (!isDismissed(item, dismissed)) groups[item.group].push(item);
  for (const group of GROUPS) groups[group].sort((a, b) => b.since - a.since || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { groups, count: GROUPS.reduce((sum, group) => sum + groups[group].length, 0), unreadable: [] };
}

/** A run without a conversation (started by a script or a tool) has no session to open: the Runs board lists it. */
export const codeHref = (sessionId?: string) => (sessionId ? `/code?session=${encodeURIComponent(sessionId)}` : '/runs');
const folderName = (root: string) => root.split('/').filter(Boolean).pop() || 'Codoptic';
/** A task that ends in a full stop reads badly before a colon. */
const named = (text: string) => text.trim().replace(/[.:\s]+$/, '');
const ticHref = (ticId: string) => `/tic?tic=${encodeURIComponent(ticId)}`;

/** Each source is read on its own. A source that throws is named in `unreadable`; the others still count. */
export async function needsYou({ phone = false, now = Date.now() }: { phone?: boolean; now?: number } = {}): Promise<NeedsYouView> {
  const items: NeedItem[] = [];
  const unreadable: string[] = [];
  const read = async (name: string, source: () => Promise<NeedItem[]>) => {
    try {
      items.push(...(await source()));
    } catch {
      unreadable.push(name);
    }
  };
  await Promise.all([
    read('Code runs', () => codeRunsCached(now)),
    read('Failed runs', () => failedRuns(now)),
    read('Goals', goalItems),
    read('Tic', () => ticItems(phone)),
    read('Merge queue', mergeNeeds),
    read('Research', reportItems),
    read('Reviews and audits', () => reviewItems(now)),
    read('Issues', deliveryNeeds),
    read('Workflows', workflowNeeds),
    ...(phone ? [] : [read('Shared links', async () => shareCommentNeeds(now))]),
  ]);
  const dismissed = await dismissedMap();
  const view = groupNeeds(items, dismissed);
  // The whole card is for the Mac's list. The phone opens a request in full by itself.
  if (phone) for (const group of GROUPS) view.groups[group] = view.groups[group].map(({ card: _card, ...item }) => item);
  return redactSecretsDeep({ ...view, unreadable: unreadable.sort() }) as NeedsYouView;
}

/**
 * What changed in the Code runs since the last look: each run's state and times, the approvals parked for an answer, and which
 * runs are live. Reading these is cheap; the home view that follows is not.
 */
export async function codeFingerprint(): Promise<string> {
  const records = await allRunRecords();
  const runs = records.map((run) => `${run.runId}:${run.state}:${run.updatedAt}:${run.endedAt ?? ''}:${run.needsLook ? 1 : 0}:${isLive(run.runId) ? 1 : 0}`).join('|');
  // Every parked call, the runs' own as well as the folder questions: a run's record is written to disk only now and then.
  const parked = listAllParkedToolCalls().map((call) => `${call.runId}/${call.toolCallId}`).sort().join(',');
  return createHash('sha1').update(`${runs}#${parked}`).digest('hex');
}

/** The Code runs part, reused while nothing in it changed. Reused at most CODE_CACHE_MS, so a missed change is seen soon after. */
async function codeRunsCached(now: number): Promise<NeedItem[]> {
  const key = await codeFingerprint();
  if (codeMemo && codeMemo.key === key && now - codeMemo.at < CODE_CACHE_MS) return codeMemo.items;
  const items = await codeRuns();
  codeMemo = { key, at: now, items };
  return items;
}

/**
 * The full card of a question about a folder: trust in its files or hooks, or a tool server. It belongs to no conversation, so there
 * is no other page to open for it: the list shows what would be allowed and takes the answer.
 */
export function folderCard(call: ParkedToolCall): Pick<NeedItem, 'card'> {
  if (call.runId || !folderQuestion(call.name)) return {};
  const [card] = reduceToolApprovals([], { type: 'tool.approval.required', payload: { toolCallId: call.toolCallId, tool: call.name, reason: call.reason, input: call.input, cwd: call.cwd, card: call.card } });
  return card ? { card } : {};
}

/** Approvals and questions from the phone's home view, and runs that are ready to build, merge or read. */
async function codeRuns(): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  const view = await home();
  // A round of an improve goal is not a run of its own here: its goal shows what it waits for (goalItems), once.
  const rounds = await roundRunIds();
  for (const need of view.needs) {
    if (rounds.has(need.runId)) continue;
    const who = `Code agent in ${need.project}`;
    const href = codeHref(need.sessionId);
    if (need.kind === 'approval') {
      // Decline here always; Approve only for a plain request. A risky one opens in full first, and a Mac-only setup goes to the run.
      const call = need.toolCallId ? getParkedToolCall(need.toolCallId) ?? null : null;
      out.push({ id: `approval:${need.toolCallId}`, group: 'waiting', kind: 'approval', who, what: need.message.headline, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, ...approvalFields(need, call), ...(call ? folderCard(call) : {}), dismissable: false });
    } else if (need.kind === 'question') {
      out.push({ id: `question:${need.runId}`, group: 'waiting', kind: 'question', who, what: need.message.headline, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, ask: questionAsk(need), dismissable: false });
    } else if (need.kind === 'review') {
      out.push({ id: `review:${need.runId}`, group: 'ready', kind: 'review', who, what: `${named(need.task)}: changes to keep or undo`, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, dismissable: false });
    } else if (need.kind === 'interrupted') {
      out.push({ id: `interrupted:${need.runId}`, group: 'wrong', kind: 'cut_off', who, what: `${named(need.task)}: cut off. It can carry on.`, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, dismissable: true });
    }
  }
  for (const run of view.runs) {
    if (rounds.has(run.runId)) continue;
    const href = codeHref(run.sessionId);
    const who = `Code agent in ${run.project}`;
    if (run.planReady) out.push({ id: `plan:${run.runId}`, group: 'ready', kind: 'plan', who, what: `${run.title}: plan ready to read or build`, since: run.endedAt ?? run.updatedAt, at: run.updatedAt, href, runId: run.runId, sessionId: run.sessionId, dismissable: false });
    if (run.toMerge) out.push({ id: `merge:${run.runId}`, group: 'ready', kind: 'merge', who, what: `${run.title}: work to merge or drop`, since: run.endedAt ?? run.updatedAt, at: run.updatedAt, href, runId: run.runId, sessionId: run.sessionId, dismissable: false });
  }
  return out;
}

/** The runs that are rounds of an improve goal, which Needs you leaves to their goal. */
async function roundRunIds(): Promise<Set<string>> {
  return new Set((await allRunRecords()).filter((run) => run.improveGoal !== undefined).map((run) => run.runId));
}

async function failedRuns(now: number): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  const rounds = await roundRunIds();
  for (const run of await listRunRecords(isLive, Number.POSITIVE_INFINITY)) {
    if (rounds.has(run.runId) || run.comparisonId || run.state !== 'failed' || !hasEnded(run.state) || now - run.updatedAt > FAILED_MS) continue;
    out.push({ id: `failed:${run.runId}`, group: 'wrong', kind: 'failed', who: `Code agent in ${run.projectName}`, what: `${run.title}: stopped with an error${run.note ? `. ${run.note}` : ''}`, since: run.updatedAt, at: run.updatedAt, href: codeHref(run.sessionId), runId: run.runId, sessionId: run.sessionId, dismissable: true });
  }
  return out;
}

async function goalItems(): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  for (const goal of await listGoals()) {
    if (goal.kind !== 'goal') continue;
    const who = `Goal in ${folderName(goal.projectRoot)}`;
    const href = codeHref(goal.sessionId);
    if (goal.status === 'waiting') out.push({ id: `goal:${goal.sessionId}`, group: 'waiting', kind: 'goal_waiting', who, what: `${named(goal.condition)}${goal.note ? `: ${goal.note}` : ''}`, since: goal.updatedAt, at: goal.updatedAt, href, runId: goal.runId, sessionId: goal.sessionId, dismissable: false });
    else if (goal.goalKind === 'improve') {
      const item = askingNeedItem(goal, await improveAsking(goal.sessionId));
      if (item) out.push({ ...item, who, href });
    }
    else if (goal.status === 'failed' || goal.status === 'stalled' || goal.status === 'out_of_time') out.push({ id: `goal-stopped:${goal.sessionId}`, group: 'wrong', kind: 'goal_stopped', who, what: `${named(goal.condition)}: ${goal.note ?? 'stopped before it was met'}`, since: goal.updatedAt, at: goal.updatedAt, href, runId: goal.runId, sessionId: goal.sessionId, dismissable: true });
  }
  return out;
}

/** The approval a round of this improve goal waits on, if any. */
async function improveAsking(sessionId: string) {
  return roundAskingFor(sessionId, await allRunRecords(), (runId) => listParkedToolCalls(runId));
}

async function reportItems(): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  for (const report of await listRecords(200)) {
    if (report.status !== 'partial') continue;
    const href = `/research/${encodeURIComponent(report.id)}`;
    const name = report.title || report.question;
    if (report.stage === 'plan_ready') out.push({ id: `report-plan:${report.id}`, group: 'waiting', kind: 'report_plan', who: 'Research', what: `${named(name)}: the plan is ready to check before any page is read`, since: report.updatedAt, at: report.updatedAt, href, dismissable: false });
    else if (report.stage !== 'done') out.push({ id: `report:${report.id}`, group: 'wrong', kind: 'report_stopped', who: 'Research', what: `${named(name)}: stopped before the report was written. It can carry on.`, since: report.updatedAt, at: report.updatedAt, href, dismissable: true });
  }
  return out;
}

/** Reviews and audits: finished ones nobody opened wait to be read; failed ones went wrong. Recent only. */
async function reviewItems(now: number): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  for (const review of (await listReviews()) as CodeReview[]) {
    if (now - review.updatedAt > FAILED_MS) continue;
    const who = review.audit ? 'Security audit' : 'Review';
    if (review.state === 'done' && !review.seenAt) {
      const real = review.findings.filter((finding) => finding.ruling === 'real').length;
      out.push({ id: `review-ready:${review.id}`, group: 'ready', kind: 'review_ready', who, what: `${named(review.title)}: finished${real ? `, ${real} to look at` : ''}`, since: review.endedAt ?? review.updatedAt, at: review.updatedAt, href: `/runs#reviews/${encodeURIComponent(review.id)}`, reviewId: review.id, dismissable: false });
    } else if (review.state === 'failed') {
      out.push({ id: `review-failed:${review.id}`, group: 'wrong', kind: 'review_failed', who, what: `${named(review.title)}: stopped${review.error ? `. ${review.error}` : ''}`, since: review.updatedAt, at: review.updatedAt, href: `/runs#reviews/${encodeURIComponent(review.id)}`, reviewId: review.id, dismissable: true });
    }
  }
  return out;
}

/** Tic's approvals and open choices, each row to its own Tic. A private chat shows one line with nothing from it, on the phone. */
async function ticItems(phone: boolean): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  const profiles = await listTics();
  for (const profile of profiles) {
    const view = await ticView(profile.id).catch(() => null);
    if (!view) continue;
    // A choice stays open until the person writes again: the same test the Tic screen uses.
    const open = view.entries.filter((entry, index) => (entry.choices?.options.length ?? 0) > 0 && !view.entries.slice(index + 1).some((later) => later.role === 'you'));
    if (phone && view.private) {
      if (view.approvals.length || open.length) out.push({ id: `tic-private:${profile.id}`, group: 'waiting', kind: 'tic_private', who: 'Tic', what: 'Tic is waiting for you on your Mac', since: Math.min(...view.approvals.map((approval) => approval.createdAt), ...open.map((entry) => entry.at)), at: 0, href: '/tic', dismissable: false });
      continue;
    }
    const who = profiles.length > 1 ? `Tic (${profile.name})` : 'Tic';
    for (const approval of view.approvals) {
      out.push({ id: `tic-approval:${approval.id}`, group: 'waiting', kind: 'tic_approval', who, what: `${toolWords(approval.tool)}${approval.target ? `: ${approval.target}` : ''}`, since: approval.createdAt, at: approval.createdAt, href: ticHref(profile.id), ticId: profile.id, dismissable: false });
    }
    // A tool server's question waiting on the Tic screen (a form with several fields, or a job with no chat).
    for (const question of view.serverQuestions ?? []) {
      const line = question.prompt.split('\n').find((part) => part.trim())?.trim() ?? `${question.server} asks a question`;
      out.push({ id: `tic-server-question:${profile.id}:${question.id}`, group: 'waiting', kind: 'tic_question', who, what: line.slice(0, 160), since: question.at, at: question.at, href: ticHref(profile.id), ticId: profile.id, dismissable: false });
    }
    for (const entry of open) {
      const line = (entry.shown ?? entry.text).split('\n').find((part) => part.trim())?.trim() ?? 'Tic has a question';
      out.push({ id: `tic-question:${profile.id}:${entry.id}`, group: 'waiting', kind: 'tic_question', who, what: line.slice(0, 160), since: entry.at, at: entry.at, href: ticHref(profile.id), ticId: profile.id, dismissable: false });
    }
  }
  return out;
}
