import { toolWords } from '@/components/tic/labels';
import { listGoals } from '@/lib/code-space/runtime/goalStore';
import { hasEnded, listRunRecords } from '@/lib/code-space/runtime/runIndex';
import { home, isLive } from '@/lib/remote/inbox';
import { listRecords } from '@/lib/research/store';
import { redactSecretsDeep } from '@/lib/security/secrets';
import { ticView } from '@/lib/tic/api';
import { listTics } from '@/lib/tic/store';
import { dismissedMap, isDismissed } from './dismissed';
import { mergeNeeds } from './mergeItems';
import type { NeedGroup, NeedItem, NeedsYouView } from './types';

/**
 * Everything waiting for the person, across Code Space runs and goals, Tic, and research. Built on the same sources as the
 * phone's home view and the Tic and research screens, so an item answered anywhere else drops out on the next look.
 * Plain words only: who asks, what, and where to open it.
 */

/** A run that failed longer ago than this is history, not something to look at. */
export const FAILED_MS = 3 * 24 * 60 * 60_000;
const GROUPS: NeedGroup[] = ['waiting', 'ready', 'wrong'];

/** Sorts newest first and splits into the three groups. Dismissed items are left out unless something new happened to them. */
export function groupNeeds(items: readonly NeedItem[], dismissed: Record<string, number> = {}): NeedsYouView {
  const groups: Record<NeedGroup, NeedItem[]> = { waiting: [], ready: [], wrong: [] };
  for (const item of items) if (!isDismissed(item, dismissed)) groups[item.group].push(item);
  for (const group of GROUPS) groups[group].sort((a, b) => b.since - a.since || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { groups, count: GROUPS.reduce((sum, group) => sum + groups[group].length, 0) };
}

const codeHref = (sessionId: string) => `/code?session=${encodeURIComponent(sessionId)}`;
const folderName = (root: string) => root.split('/').filter(Boolean).pop() || 'Codoptic';

/**
 * The list. With `phone`, Tic conversations marked private are left out: the phone does not show them.
 */
export async function needsYou({ phone = false, now = Date.now() }: { phone?: boolean; now?: number } = {}): Promise<NeedsYouView> {
  const items: NeedItem[] = [];
  const view = await home();

  for (const need of view.needs) {
    const who = `Code agent in ${need.project}`;
    const href = codeHref(need.sessionId ?? '');
    if (need.kind === 'approval') {
      // Approve or decline here only when the tool call is plain: a passkey, a Mac-only setup and a question for the screen go to the run.
      const answerable = !need.atMac && !need.critical && !need.yours && !need.form;
      items.push({ id: `approval:${need.toolCallId}`, group: 'waiting', kind: 'approval', who, what: need.message.headline, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, decide: answerable && need.toolCallId ? { toolCallId: need.toolCallId } : undefined, dismissable: false });
    } else if (need.kind === 'question') {
      items.push({ id: `question:${need.runId}`, group: 'waiting', kind: 'question', who, what: need.message.headline, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, dismissable: false });
    } else if (need.kind === 'review') {
      items.push({ id: `review:${need.runId}`, group: 'ready', kind: 'review', who, what: `${need.task}: changes to keep or undo`, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, dismissable: false });
    } else if (need.kind === 'interrupted') {
      items.push({ id: `interrupted:${need.runId}`, group: 'wrong', kind: 'cut_off', who, what: `${need.task}: cut off. It can carry on.`, since: need.since, at: need.since, href, runId: need.runId, sessionId: need.sessionId, dismissable: true });
    }
  }

  for (const run of view.runs) {
    const href = codeHref(run.sessionId);
    const who = `Code agent in ${run.project}`;
    if (run.planReady) items.push({ id: `plan:${run.runId}`, group: 'ready', kind: 'plan', who, what: `${run.title}: plan ready to read or build`, since: run.endedAt ?? run.updatedAt, at: run.updatedAt, href, runId: run.runId, sessionId: run.sessionId, dismissable: false });
    if (run.toMerge) items.push({ id: `merge:${run.runId}`, group: 'ready', kind: 'merge', who, what: `${run.title}: work to merge or drop`, since: run.endedAt ?? run.updatedAt, at: run.updatedAt, href, runId: run.runId, sessionId: run.sessionId, dismissable: false });
  }

  for (const run of await listRunRecords(isLive, Number.POSITIVE_INFINITY)) {
    if (run.comparisonId || run.state !== 'failed' || !hasEnded(run.state) || now - run.updatedAt > FAILED_MS) continue;
    items.push({ id: `failed:${run.runId}`, group: 'wrong', kind: 'failed', who: `Code agent in ${run.projectName}`, what: `${run.title}: stopped with an error${run.note ? `. ${run.note}` : ''}`, since: run.updatedAt, at: run.updatedAt, href: codeHref(run.sessionId), runId: run.runId, sessionId: run.sessionId, dismissable: true });
  }

  for (const goal of await listGoals()) {
    if (goal.kind !== 'goal') continue;
    const who = `Goal in ${folderName(goal.projectRoot)}`;
    const href = codeHref(goal.sessionId);
    if (goal.status === 'waiting') items.push({ id: `goal:${goal.sessionId}`, group: 'waiting', kind: 'goal_waiting', who, what: `${goal.condition}${goal.note ? `: ${goal.note}` : ''}`, since: goal.updatedAt, at: goal.updatedAt, href, runId: goal.runId, sessionId: goal.sessionId, dismissable: false });
    else if (goal.status === 'failed' || goal.status === 'stalled' || goal.status === 'out_of_time') items.push({ id: `goal-stopped:${goal.sessionId}`, group: 'wrong', kind: 'goal_stopped', who, what: `${goal.condition}: ${goal.note ?? 'stopped before it was met'}`, since: goal.updatedAt, at: goal.updatedAt, href, runId: goal.runId, sessionId: goal.sessionId, dismissable: true });
  }

  items.push(...(await mergeNeeds()));
  items.push(...(await ticItems(phone)));

  for (const report of await listRecords(200)) {
    if (report.status !== 'partial') continue;
    const href = `/research/${encodeURIComponent(report.id)}`;
    const name = report.title || report.question;
    if (report.stage === 'plan_ready') items.push({ id: `report-plan:${report.id}`, group: 'waiting', kind: 'report_plan', who: 'Research', what: `${name}: the plan is ready to check before any page is read`, since: report.updatedAt, at: report.updatedAt, href, dismissable: false });
    else if (report.stage !== 'done') items.push({ id: `report:${report.id}`, group: 'wrong', kind: 'report_stopped', who: 'Research', what: `${name}: stopped before the report was written. It can carry on.`, since: report.updatedAt, at: report.updatedAt, href, dismissable: true });
  }

  const dismissed = await dismissedMap();
  return redactSecretsDeep(groupNeeds(items, dismissed)) as NeedsYouView;
}

/** Tic's approvals and open choices. Tic's own screen shows the same things, so nothing new is revealed. */
async function ticItems(phone: boolean): Promise<NeedItem[]> {
  const out: NeedItem[] = [];
  const profiles = await listTics();
  for (const profile of profiles) {
    const view = await ticView(profile.id).catch(() => null);
    if (!view || (phone && view.private)) continue;
    const who = profiles.length > 1 ? `Tic (${profile.name})` : 'Tic';
    for (const approval of view.approvals) {
      out.push({ id: `tic-approval:${approval.id}`, group: 'waiting', kind: 'tic_approval', who, what: `${toolWords(approval.tool)}${approval.target ? `: ${approval.target}` : ''}`, since: approval.createdAt, at: approval.createdAt, href: '/tic', dismissable: false });
    }
    view.entries.forEach((entry, index) => {
      const options = entry.choices?.options ?? [];
      // A choice stays open until the person writes again: the same test the Tic screen uses.
      if (!options.length || view.entries.slice(index + 1).some((later) => later.role === 'you')) return;
      const line = (entry.shown ?? entry.text).split('\n').find((part) => part.trim())?.trim() ?? 'Tic has a question';
      out.push({ id: `tic-question:${profile.id}:${entry.id}`, group: 'waiting', kind: 'tic_question', who, what: line.slice(0, 160), since: entry.at, at: entry.at, href: '/tic', dismissable: false });
    });
  }
  return out;
}
