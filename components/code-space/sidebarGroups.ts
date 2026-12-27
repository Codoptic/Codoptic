import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import type { CodeSpaceAgentSession, CodeSpaceProject } from '@/lib/code-space/core';

/** One row of the conversation list: a conversation this page holds, or one that was started elsewhere and is opened on a click. */
export interface SidebarRow {
  id: string;
  title: string;
  updatedAt: number;
  pinned: boolean;
  archived: boolean;
  session?: CodeSpaceAgentSession;
  state?: ConversationState;
}
export interface SidebarGroup {
  key: string;
  name: string;
  /** The project's folder; empty for conversations without one. */
  root: string;
  project?: CodeSpaceProject;
  rows: SidebarRow[];
}

const bare = (root = '') => root.replace(/\/+$/, '');

/**
 * Conversations by project, the one used last first. A run started from a phone, on a schedule or by another run sits under its
 * project too, so nothing that works on this Mac is out of sight.
 */
export function groupConversations(input: { projects: CodeSpaceProject[]; sessions: CodeSpaceAgentSession[]; states: ConversationState[]; filter: string; hidden?: ReadonlySet<string> }): { pinned: SidebarRow[]; groups: SidebarGroup[]; archived: SidebarRow[] } {
  const wanted = input.filter.trim().toLowerCase();
  const states = new Map(input.states.map((state) => [state.sessionId, state]));
  const byId = new Map(input.projects.map((project) => [project.id, project]));
  const byRoot = new Map(input.projects.map((project) => [bare(project.rootPath), project]));
  const groups = new Map<string, SidebarGroup>(input.projects.map((project) => [project.id, { key: project.id, name: project.name, root: project.rootPath ?? '', project, rows: [] }]));
  const pinned: SidebarRow[] = [];
  const archived: SidebarRow[] = [];
  const put = (key: string, name: string, root: string, row: SidebarRow) => {
    if (row.archived) return void archived.push(row);
    if (row.pinned) return void pinned.push(row);
    const group = groups.get(key) ?? { key, name, root, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  };
  const held = new Set<string>();
  for (const session of input.sessions) {
    held.add(session.id);
    if (wanted && !session.title.toLowerCase().includes(wanted) && !session.messages.some((message) => message.role === 'user' && message.content.toLowerCase().includes(wanted))) continue;
    const state = states.get(session.id);
    const project = session.projectId ? byId.get(session.projectId) : undefined;
    put(project?.id ?? 'none', project?.name ?? 'No project', project?.rootPath ?? '', { id: session.id, title: session.title, updatedAt: Math.max(session.updatedAt, state?.updatedAt ?? 0), pinned: Boolean(session.pinned), archived: session.archived, session, state });
  }
  for (const state of input.states) {
    if (held.has(state.sessionId) || input.hidden?.has(state.sessionId) || (wanted && !`${state.title} ${state.request}`.toLowerCase().includes(wanted))) continue;
    // A run in its own copy of a project belongs with the project.
    const project = byRoot.get(bare(state.projectRoot)) ?? input.projects.find((item) => item.name === state.projectName);
    put(project?.id ?? state.projectRoot, project?.name ?? state.projectName, project?.rootPath ?? state.projectRoot, { id: state.sessionId, title: state.title, updatedAt: state.updatedAt, pinned: Boolean(state.pinned), archived: Boolean(state.archived), state });
  }
  const newest = (a: SidebarRow, b: SidebarRow) => b.updatedAt - a.updatedAt;
  for (const group of groups.values()) group.rows.sort(newest);
  const latest = (group: SidebarGroup) => group.rows[0]?.updatedAt ?? group.project?.updatedAt ?? 0;
  return { pinned: pinned.sort(newest), archived: archived.sort(newest), groups: [...groups.values()].filter((group) => group.rows.length || !wanted).sort((a, b) => latest(b) - latest(a) || a.name.localeCompare(b.name)) };
}

export type RowMark = 'working' | 'needs' | 'failed' | 'asleep' | 'unread' | 'cut' | 'none';

/** What a row's mark says. Only what differs from "finished and read" gets one, so the list stays calm. */
export function markOf(row: SidebarRow, running: boolean, active: boolean): { mark: RowMark; word: string } {
  const { session, state } = row;
  if (session?.diffConfirmation || session?.status === 'blocked' || (!running && session?.clarifyingQuestions?.length) || state?.state === 'waiting' || session?.runtimeStatus === 'needs_review') return { mark: 'needs', word: 'Needs you' };
  if (running || state?.state === 'working' || state?.state === 'queued') return { mark: 'working', word: 'Working' };
  if (state?.state === 'blocked') return { mark: 'needs', word: 'Its model is not answering' };
  if (state?.state === 'asleep') return { mark: 'asleep', word: 'Asleep, wakes by itself' };
  if (session?.runtimeStatus === 'failed' || state?.state === 'failed') return { mark: 'failed', word: 'Failed' };
  if (session?.status === 'interrupted' || (!session && state?.state === 'interrupted')) return { mark: 'cut', word: 'Stopped by a restart' };
  if (!active && (session ? Boolean(session.messages.length) && row.updatedAt > (session.seenAt ?? row.updatedAt) : Date.now() - row.updatedAt < 86_400_000)) return { mark: 'unread', word: 'Finished, not read yet' };
  return { mark: 'none', word: session?.messages.length || state ? 'Finished' : 'New' };
}
