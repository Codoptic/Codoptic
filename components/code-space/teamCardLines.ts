import type { TeamCardMember } from '@/lib/code-space/runtime/team/teamCard';
import type { TaskState } from '@/lib/code-space/runtime/taskBoard';

/** The team card's words, shared by the Mac pane and the phone so both say the same thing. */

/** A helper's state as the task list words it (the same states as its own row). */
export const MEMBER_STATE: Record<TeamCardMember['state'], TaskState> = { running: 'running', done: 'done', failed: 'failed', stopped: 'stopped', timed_out: 'failed', cut_off: 'lost' };

/** A member's state word, as the phone's list says it. */
export const MEMBER_WORD: Record<TeamCardMember['state'], string> = { running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped', timed_out: 'Failed', cut_off: 'Stopped by a restart' };

const TIME = new Intl.DateTimeFormat('en-AU', { hour: 'numeric', minute: '2-digit' });

/** One line per member: what it waits for and since when, what it does now, or how it ended. */
export function memberLine(member: TeamCardMember): string | undefined {
  if (member.waitingFor) return `Waits for ${member.waitingFor.file}, held by ${member.waitingFor.holder}, since ${TIME.format(member.waitingFor.since)}`;
  if (member.state === 'running') return member.doing;
  // A restart already says so in the state word, so the line does not repeat it.
  return member.outcome === 'Stopped by a restart' ? undefined : member.outcome;
}

/** A member's name in the card: its one item says what it does, otherwise the task's title, otherwise its role. The Mac and the phone both use this. */
export function memberName(member: TeamCardMember, taskTitle?: string): string {
  return member.items.length === 1 ? member.items[0]! : taskTitle ?? member.role;
}

/** A writer's line: the helper that started it, by its role, when that helper is on this team. The Mac and the phone both use it. */
export function startedByWord(member: TeamCardMember, members: TeamCardMember[]): string | undefined {
  const starter = member.startedBy ? members.find((entry) => entry.helperId === member.startedBy) : undefined;
  return starter ? `Started by ${starter.role}` : undefined;
}

export const unreadWord = (count: number): string => (count === 1 ? '1 unread message' : `${count} unread messages`);

/** `3 helpers, 2 working`. */
export function teamSummary(members: number, working: number): string {
  return `${members} helpers, ${working} working`;
}
