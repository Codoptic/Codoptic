import { redactSecretText } from '@/lib/security/secrets';
import type { HelperState, HelperView } from '../helperBoard';
import type { TeamMail, TeamRecord } from './teamStore';

/**
 * The team card's rows, built in one place so the Mac and the phone say the same. A member's items come from the task list's
 * owners while it runs (a restart clears the claims but not the member's list), and from the team record once it has ended.
 */
export interface TeamCardMember {
  /** The task row's id (`helper:<run>/<helper>`), so the card can message or stop this member. */
  id: string;
  helperId: string;
  role: string;
  state: HelperState;
  /** Running: what it did last, or that it has not done anything yet. */
  doing?: string;
  /** Running and queued for a file another helper holds: the file, and who holds it. */
  waitingFor?: { file: string; holder: string; since: number };
  /** The helper that started this one, when that helper is a member of this team: it is listed right after it. */
  startedBy?: string;
  /** Ended: how it ended with the checks that really ran. */
  outcome?: string;
  items: string[];
  /** Messages to this member that it has not read yet. */
  unread: number;
  canMessage: boolean;
  canStop: boolean;
}

export interface TeamCard {
  title: string;
  reason: string;
  startedAt: number;
  members: TeamCardMember[];
  working: number;
  unread: number;
  /** Members that can be stopped. Zero when the run has ended. */
  stoppable: number;
}

export interface TeamCardInput {
  runId: string;
  team: TeamRecord;
  mail: TeamMail[];
  /** The helpers of this run: live ones, or those read from the run's log once it has ended. */
  helpers: HelperView[];
  /** The task list as the run has it now, with each open item's owner. Empty once the run is gone. */
  boardItems: Array<{ id: string; text: string; owner?: string }>;
  /** Whether the run is still working. Only then can a member be messaged or stopped. */
  live: boolean;
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);
const firstLine = (text: string) => redactSecretText(text).trim().split('\n')[0] ?? '';

/**
 * How a member ended, in one line, from its footer (helperFooter's lines, not a second reading of the checks): a failed check
 * first, then what is not verified, then a passed check, and otherwise that no check ran.
 */
export function endedOutcome(footer: string | undefined): string {
  if (!footer) return 'No record of its checks';
  const lines = footer.split('\n').map((line) => line.trim());
  const failed = lines.find((line) => line.startsWith('Check failed:'));
  if (failed) return firstLine(failed);
  const unverified = lines.find((line) => line.startsWith('Not verified:'));
  if (unverified) return firstLine(unverified);
  if (lines.some((line) => line.startsWith('Check passed:'))) return 'Checks passed';
  return 'No checks ran';
}

/** The card for a team of two or more members, or undefined when the plan is not a team (or the team is not this run's). */
export function teamCardOf(input: TeamCardInput): TeamCard | undefined {
  const { team } = input;
  if (team.mode !== 'team' || team.members.length < 2) return undefined;
  if (team.runId !== undefined && team.runId !== input.runId) return undefined;
  const views = new Map(input.helpers.map((view) => [view.id, view]));
  const owned = (helperId: string) => input.boardItems.filter((item) => item.owner === helperId).map((item) => item.id);
  const textOf = new Map(input.boardItems.map((item) => [item.id, item.text]));
  const known = new Set(team.members.map((member) => member.helperId));
  // A member started by another member is listed right after it, so the card reads as the helper and the work it started.
  const startedByMember = (member: TeamRecord['members'][number]) => (member.startedBy && known.has(member.startedBy) && member.startedBy !== member.helperId ? member.startedBy : undefined);
  const ordered = ((): TeamRecord['members'] => {
    const placed = new Set<string>();
    const out: TeamRecord['members'] = [];
    const place = (member: TeamRecord['members'][number]) => {
      if (placed.has(member.helperId)) return;
      placed.add(member.helperId);
      out.push(member);
      for (const child of team.members) if (startedByMember(child) === member.helperId) place(child);
    };
    for (const member of team.members) if (!startedByMember(member)) place(member);
    for (const member of team.members) place(member);
    return out;
  })();
  const members = ordered.map((member): TeamCardMember => {
    const view = views.get(member.helperId);
    // A member with no start in the run's log never started: it is a failure, not a restart.
    const state: HelperState = view?.state ?? 'failed';
    const running = state === 'running';
    const ids = running ? owned(member.helperId) : member.items;
    const items = [...new Set(ids)].map((id) => clip(firstLine(textOf.get(id) ?? id), 240));
    const waiting = running ? view?.waitingFor : undefined;
    return {
      id: `helper:${input.runId}/${member.helperId}`,
      helperId: member.helperId,
      role: redactSecretText(member.role),
      ...(startedByMember(member) ? { startedBy: startedByMember(member) } : {}),
      state,
      ...(running ? { doing: view?.lastStep ? clip(firstLine(view.lastStep), 240) : 'Starting' } : {}),
      ...(waiting ? { waitingFor: { file: redactSecretText(waiting.file), holder: redactSecretText(waiting.heldBy), since: waiting.since } } : {}),
      ...(!running ? { outcome: !view ? 'Did not start' : state === 'cut_off' ? 'Stopped by a restart' : endedOutcome(view.footer) } : {}),
      items,
      unread: input.mail.filter((mail) => mail.to === member.helperId && mail.state === 'queued').length,
      canMessage: running && input.live,
      canStop: running && input.live,
    };
  });
  return {
    title: clip(redactSecretText(team.title), 240),
    reason: clip(redactSecretText(team.reason), 400),
    startedAt: team.startedAt,
    members,
    working: members.filter((member) => member.state === 'running').length,
    unread: members.reduce((sum, member) => sum + member.unread, 0),
    stoppable: members.filter((member) => member.canStop).length,
  };
}
