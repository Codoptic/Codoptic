'use client';

import { SESSION_DRAG_TYPE } from './workspace/splitView';
import { Archive, ArchiveRestore, ChevronRight, CircleDot, Columns2, Ellipsis, Folder, FolderInput, FolderOutput, FolderPlus, GitBranch, GitFork, LoaderCircle, Moon, PackagePlus, PanelLeftClose, Pencil, Pin, PinOff, Plus, Search, SquarePen, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { AgentMark } from '@/components/agents/AgentMark';
import { Button, IconButton, Menu, type MenuItem } from '@/components/ui';
import { agentName } from '@/lib/agents/outside/types';
import type { ConversationState, ListMarks } from '@/lib/code-space/client/conversationStates';
import type { CodeSpaceAgentSession, CodeSpaceProject } from '@/lib/code-space/core';
import { groupConversations, markOf, type RowMark, type SidebarGroup, type SidebarRow } from './sidebarGroups';
import { RenameField } from './RenameField';

const DAY = 86_400_000;
/** Conversations shown per project before "Show more". */
const PER_GROUP = 6;
const FOLDED = 'codoptic:sidebar-folded';

function whenText(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  if (now - at < 7 * DAY) return `${Math.floor((now - at) / DAY)}d`;
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export interface SessionSidebarProps {
  width: number | string;
  projects: CodeSpaceProject[];
  activeProject: CodeSpaceProject | null;
  sessions: CodeSpaceAgentSession[];
  /** Every conversation on this Mac as the server sees it, those this page did not start included. */
  states: ConversationState[];
  activeSessionId: string | null;
  runningSessionIds: ReadonlySet<string>;
  onSelectProject: (id: string) => void;
  onOpenFolder: () => void;
  onCloneRepository: () => void;
  onFreshStart: () => void;
  onRenameProject: (project: CodeSpaceProject) => void;
  onRemoveProject: (project: CodeSpaceProject) => void;
  /** A new conversation in this project, or in the open one. */
  onNewSession: (projectId?: string) => void;
  onSelectSession: (session: CodeSpaceAgentSession) => void;
  /** Split view: opens the conversation beside the one in view. Absent where there is no split (the phone). */
  onOpenBeside?: (session: CodeSpaceAgentSession) => void;
  /** Opens a conversation that was started elsewhere. */
  onOpenState: (state: ConversationState) => void;
  onRenameSession: (session: CodeSpaceAgentSession) => void;
  /** The conversation whose name is being edited on its row. */
  renamingId?: string | null;
  /** Gives back the typed name, or null when the edit was cancelled. */
  onFinishRename: (session: CodeSpaceAgentSession, title: string | null) => void;
  onChangeSession: (session: CodeSpaceAgentSession, change: Pick<Partial<CodeSpaceAgentSession>, 'archived' | 'pinned' | 'seenAt'>) => void;
  /** A copy of the conversation up to its last finished reply, to go another way with. */
  onForkSession: (session: CodeSpaceAgentSession) => void;
  /** Puts a conversation under another project: its next run works in that folder. */
  onMoveConversation: (sessionId: string, project: CodeSpaceProject) => void;
  onDeleteSession: (session: CodeSpaceAgentSession) => void | Promise<void>;
  /** The same for a conversation that was started elsewhere and never opened here. */
  onMarkState: (state: ConversationState, change: ListMarks) => void;
  onRenameState: (state: ConversationState) => void;
  onRemoveStates: (sessionIds: string[]) => void | Promise<void>;
  /** Renames the folder of a group that is not one of the projects. */
  onRenameFolder: (root: string, name: string) => void;
  onClose: () => void;
}

const DOT: Partial<Record<RowMark, string>> = { needs: 'bg-warn', failed: 'bg-danger', unread: 'bg-accent', cut: 'border border-warn' };

function Mark({ mark, word }: { mark: RowMark; word: string }) {
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center" role="img" aria-label={word} title={word}>
      {mark === 'working' ? <LoaderCircle size={14} aria-hidden className="text-accent motion-safe:animate-spin" /> : mark === 'asleep' ? <Moon size={13} aria-hidden className="text-ink-400" /> : <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[mark] ?? ''}`} />}
    </span>
  );
}

/** A right-click on a row opens the row's own menu, the one behind its three dots. */
function openRowMenu(event: MouseEvent<HTMLElement>) {
  const menu = event.currentTarget.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!menu) return;
  event.preventDefault();
  menu.click();
}

const STOP_FIRST = 'Stop its run first';

function readFolded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(FOLDED) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

/** Every conversation on this Mac, by project, with a mark only where something is going on. */
export function SessionSidebar(props: SessionSidebarProps) {
  const { projects, activeProject, sessions, states, activeSessionId, runningSessionIds } = props;
  const [filter, setFilter] = useState('');
  const [searching, setSearching] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [whole, setWhole] = useState<Set<string>>(new Set());
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [toDelete, setToDelete] = useState<SidebarRow | null>(null);
  const [toRemove, setToRemove] = useState<SidebarGroup | null>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => setFolded(readFolded()), []);
  useEffect(() => { if (searching) search.current?.focus(); }, [searching]);
  const now = Date.now();
  const { pinned, groups, archived } = useMemo(() => groupConversations({ projects, sessions, states, filter }), [projects, sessions, states, filter]);

  const fold = (key: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      localStorage.setItem(FOLDED, JSON.stringify([...next]));
      return next;
    });

  const row = (item: SidebarRow) => {
    const { session, state } = item;
    const active = item.id === activeSessionId;
    const look = markOf(item, runningSessionIds.has(item.id), active);
    const working = look.mark === 'working';
    const held = working || look.mark === 'asleep' || state?.state === 'waiting' ? STOP_FIRST : session?.diffConfirmation || session?.pendingPanelDiffs?.length ? 'Keep or undo its changes first' : undefined;
    const elsewhere = projects.filter((project) => project.rootPath && project.id !== session?.projectId && (session || project.rootPath !== state?.projectRoot));
    const unread = look.mark === 'unread';
    const kept = session && !session.archived ? session : undefined;
    // A conversation this page never opened is marked on the server alone.
    const mark = (change: ListMarks) => (session ? props.onChangeSession(session, change) : state && props.onMarkState(state, change));
    const actions: MenuItem[] = [
      ...(item.archived ? [{ id: 'restore', label: 'Bring back', icon: ArchiveRestore, shortcut: 'A', onSelect: () => mark({ archived: false }) }] : []),
      ...(item.archived ? [] : [{ id: 'pin', label: item.pinned ? 'Unpin' : 'Pin', icon: item.pinned ? PinOff : Pin, shortcut: 'P', onSelect: () => mark({ pinned: !item.pinned }) }]),
      ...(kept && !active && kept.messages.length && (unread || look.mark === 'none') ? [{ id: 'unread', label: unread ? 'Mark as read' : 'Mark as unread', icon: CircleDot, shortcut: 'U', onSelect: () => props.onChangeSession(kept, { seenAt: unread ? Date.now() : 0 }) }] : []),
      { id: 'rename', label: 'Rename', icon: Pencil, tone: 'change', shortcut: 'R', onSelect: () => (session ? props.onRenameSession(session) : state && props.onRenameState(state)) },
      { id: 'move', label: 'Move', icon: FolderOutput, separated: true, disabled: Boolean(held) || !elsewhere.length, hint: held ?? (elsewhere.length ? undefined : 'Add another project first'), items: elsewhere.map((project) => ({ id: project.id, label: project.name, hint: elsewhere.filter((other) => other.name === project.name).length > 1 ? project.rootPath : undefined, icon: Folder, onSelect: () => props.onMoveConversation(item.id, project) })) },
      ...(props.onOpenBeside && session ? [{ id: 'beside', label: 'Open beside', icon: Columns2, hint: 'Shows it next to the one you have open', onSelect: () => props.onOpenBeside?.(session) }] : []),
      { id: 'fork', label: 'Fork', icon: GitFork, tone: 'go', shortcut: 'F', disabled: !session, hint: session ? undefined : 'Open it first', onSelect: () => session && props.onForkSession(session) },
      ...(!item.archived && !working ? [{ id: 'archive', label: 'Archive', icon: Archive, shortcut: 'A', separated: true, onSelect: () => mark({ archived: true, pinned: false }) }] : []),
      { id: 'delete', label: 'Delete', icon: Trash2, tone: 'stop', shortcut: 'Backspace', separated: item.archived || working, disabled: working, hint: working ? STOP_FIRST : undefined, onSelect: () => setToDelete(item) },
    ];
    const agent = session?.agent?.id ?? state?.agent;
    return (
      <li key={item.id} draggable={Boolean(props.onOpenBeside && session)} onDragStart={(event) => { if (!session || !props.onOpenBeside) return; event.dataTransfer.setData(SESSION_DRAG_TYPE, session.id); event.dataTransfer.effectAllowed = 'copyMove'; }} onContextMenu={openRowMenu} onKeyDown={(event) => { if (event.key === 'F2' && session && item.id !== props.renamingId) { event.preventDefault(); props.onRenameSession(session); } }} className={`group/row relative flex items-center rounded-md ${active ? 'bg-ink-700/70' : 'hover:bg-ink-800 focus-within:bg-ink-800'}`}>
        {session && props.renamingId === session.id ? (
          <div className="flex min-h-8 min-w-0 flex-1 items-center gap-2 pl-2 pr-2">
            <Mark {...look} />
            <RenameField label="Conversation name" value={session.title} onDone={(title) => props.onFinishRename(session, title)} />
          </div>
        ) : (
        <button type="button" onClick={(event) => { if (event.metaKey && session && props.onOpenBeside) { props.onOpenBeside(session); return; } if (session) props.onSelectSession(session); else if (state) props.onOpenState(state); }} onDoubleClick={() => session && props.onRenameSession(session)} aria-current={active ? 'true' : undefined} title={item.title} className="ui-row flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md pl-2 pr-2 text-left">
          <Mark {...look} />
          <span className={`min-w-0 flex-1 truncate text-[13px] leading-5 ${active || look.mark === 'unread' || look.mark === 'needs' ? 'text-ink-100' : 'text-ink-300'} ${look.mark === 'unread' ? 'font-medium' : ''}`}>{item.title}</span>
          {session?.copyBranch && <span role="img" aria-label={`Works in its own copy, on branch ${session.copyBranch}`} title={`Own copy on branch ${session.copyBranch}`} className="shrink-0 text-accent-cool"><GitBranch size={16} aria-hidden /></span>}
          {agent && <span role="img" aria-label={`Work done by ${agentName(agent)}`} title={agentName(agent)} className="flex shrink-0 items-center"><AgentMark agent={agent} size={16} /></span>}
          <time dateTime={new Date(item.updatedAt).toISOString()} className={`shrink-0 text-[13px] tabular-nums text-ink-400 group-focus-within/row:invisible group-hover/row:invisible [@media(pointer:coarse)]:hidden`}>{whenText(item.updatedAt, now)}</time>
        </button>
        )}
          <span className="absolute right-0 flex opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 [@media(pointer:coarse)]:static [@media(pointer:coarse)]:opacity-100">
            <Menu
              label={`Actions for ${item.title}`}
              width={210}
              items={actions}
              trigger={(menu) => (
                <button {...menu} type="button" aria-label={`Actions for ${item.title}`} className="ui-target flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-400 hover:text-ink-100">
                  <Ellipsis size={16} aria-hidden />
                </button>
              )}
            />
          </span>
      </li>
    );
  };

  const group = (item: SidebarGroup) => {
    const open = Boolean(filter) || !folded.has(item.key);
    const shown = whole.has(item.key) || filter ? item.rows : item.rows.slice(0, PER_GROUP);
    // The open conversation is never hidden behind "Show more".
    const current = item.rows.find((entry) => entry.id === activeSessionId);
    const rows = current && !shown.includes(current) ? [...shown, current] : shown;
    const working = item.rows.some((entry) => markOf(entry, runningSessionIds.has(entry.id), false).mark === 'working');
    const busy = !open && working;
    const needs = !open && item.rows.some((entry) => markOf(entry, runningSessionIds.has(entry.id), false).mark === 'needs');
    const { project } = item;
    return (
      <section key={item.key} aria-label={item.name} className="mb-2">
        <div onContextMenu={openRowMenu} className="group/head relative flex items-center rounded-md hover:bg-ink-800/60 focus-within:bg-ink-800/60">
          <button type="button" aria-expanded={open} title={item.root || undefined} onClick={() => fold(item.key)} className="ui-row flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left">
            <ChevronRight size={14} aria-hidden className={`shrink-0 text-ink-500 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
            <span className={`min-w-0 truncate text-[13px] font-medium ${project && project.id === activeProject?.id ? 'text-ink-100' : 'text-ink-400'}`}>{item.name}</span>
            {(busy || needs) && <Mark mark={needs ? 'needs' : 'working'} word={needs ? 'A conversation needs you' : 'A conversation is working'} />}
          </button>
          {item.root && (
            <span className="absolute right-0 flex opacity-0 group-focus-within/head:opacity-100 group-hover/head:opacity-100 [@media(pointer:coarse)]:static [@media(pointer:coarse)]:opacity-100">
              <Menu
                label={`Actions for ${item.name}`}
                width={220}
                items={[
                  { id: 'rename', label: 'Rename', shortcut: 'R', hint: working ? STOP_FIRST : 'Renames its folder on disk', disabled: working, icon: Pencil, tone: 'change', onSelect: () => (project ? props.onRenameProject(project) : props.onRenameFolder(item.root, item.name)) },
                  { id: 'remove', label: 'Remove', shortcut: 'Backspace', hint: working ? STOP_FIRST : 'Its files stay on disk', disabled: working, icon: Trash2, tone: 'stop', onSelect: () => (project ? props.onRemoveProject(project) : setToRemove(item)) },
                ]}
                trigger={(menu) => (
                  <button {...menu} type="button" aria-label={`Actions for ${item.name}`} className="ui-target flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-400 hover:text-ink-100">
                    <Ellipsis size={16} aria-hidden />
                  </button>
                )}
              />
              {project && <IconButton icon={Plus} label={`New conversation in ${item.name}`} size="sm" onClick={() => props.onNewSession(project.id)} />}
            </span>
          )}
        </div>
        {open && (
          <ul className="pl-2">
            {rows.map(row)}
            {!item.rows.length && <li className="px-2 py-1 text-[13px] text-ink-400">No conversations yet</li>}
            {item.rows.length > PER_GROUP && !filter && (
              <li>
                <button type="button" onClick={() => setWhole((now_) => { const next = new Set(now_); if (!next.delete(item.key)) next.add(item.key); return next; })} className="ui-row min-h-8 w-full rounded-md pl-8 text-left text-[13px] text-ink-400 hover:text-ink-200">
                  {whole.has(item.key) ? 'Show fewer' : `Show ${item.rows.length - PER_GROUP} more`}
                </button>
              </li>
            )}
          </ul>
        )}
      </section>
    );
  };

  const empty = !projects.length && !sessions.length && !states.length;
  const nothing = Boolean(filter) && !pinned.length && !archived.length && !groups.length;
  return (
    <aside aria-label="Conversations" style={{ width: props.width }} className="flex min-h-0 shrink-0 flex-col bg-ink-900">
      <div className="flex h-12 shrink-0 items-center gap-1 px-2">
        <button type="button" aria-label="New conversation" title="New conversation" onClick={() => (activeProject ? props.onNewSession() : props.onOpenFolder())} className="ui-target flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-medium text-ink-100 hover:bg-ink-800">
          <SquarePen size={16} aria-hidden className="shrink-0 text-accent" />
          <span className="truncate">New</span>
        </button>
        <IconButton icon={searching ? X : Search} label={searching ? 'Close the search' : 'Find a conversation'} side="bottom" onClick={() => { setSearching(!searching); setFilter(''); }} />
        <Menu
          label="Add a project"
          align="end"
          width={230}
          items={[
            { id: 'open', label: 'Open a folder', icon: FolderInput, tone: 'go', onSelect: props.onOpenFolder },
            { id: 'clone', label: 'Clone from GitHub', icon: GitBranch, tone: 'go', onSelect: props.onCloneRepository },
            { id: 'fresh', label: 'Start something new', icon: PackagePlus, tone: 'go', onSelect: props.onFreshStart },
          ]}
          trigger={(menu) => (
            <button {...menu} type="button" aria-label="Add a project" title="Add a project" className="ui-target flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 hover:text-ink-100">
              <FolderPlus size={18} strokeWidth={1.9} aria-hidden />
            </button>
          )}
        />
        <IconButton icon={PanelLeftClose} label="Hide conversations" shortcut="⌘B" side="bottom" onClick={props.onClose} />
      </div>
      {searching && (
        <div className="shrink-0 px-2 pb-1">
          <input ref={search} value={filter} onChange={(event) => setFilter(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { setSearching(false); setFilter(''); } }} aria-label="Find a conversation" placeholder="Title or something you said" className="h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2.5 text-[13px] text-ink-100 placeholder:text-ink-500" />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-1">
        {empty && (
          <div className="px-2 py-6 text-[13px] leading-5 text-ink-400">
            <p>Open a project first. The agent works inside its folder.</p>
            <Button icon={FolderInput} tone="go" filled className="mt-3" onClick={props.onOpenFolder}>Open a folder</Button>
          </div>
        )}
        {nothing && <p className="px-2 py-6 text-[13px] text-ink-400">No conversation matches “{filter}”.</p>}
        {pinned.length > 0 && (
          <section aria-label="Pinned" className="mb-2">
            <h3 className="flex min-h-8 items-center gap-1.5 px-1.5 text-[13px] font-medium text-ink-400"><Pin size={14} aria-hidden className="text-ink-500" />Pinned</h3>
            <ul className="pl-2">{pinned.map(row)}</ul>
          </section>
        )}
        {groups.map(group)}
        {archived.length > 0 && (
          <section aria-label="Archived" className="mt-3">
            <button type="button" aria-expanded={archiveOpen || Boolean(filter)} onClick={() => setArchiveOpen(!archiveOpen)} className="ui-row flex min-h-8 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] font-medium text-ink-400 hover:bg-ink-800/60 hover:text-ink-100">
              <ChevronRight size={14} aria-hidden className={`shrink-0 transition-transform duration-150 ${archiveOpen || filter ? 'rotate-90' : ''}`} />Archived<span className="tabular-nums">{archived.length}</span>
            </button>
            {(archiveOpen || filter) && <ul className="pl-2">{archived.map(row)}</ul>}
          </section>
        )}
      </div>
      <ConfirmDialog
        open={Boolean(toDelete)}
        title={`Delete “${toDelete?.title ?? ''}”?`}
        message="The conversation leaves this list for good. Files in the project are not changed."
        confirmLabel="Delete conversation"
        onCancel={() => setToDelete(null)}
        onConfirm={() => {
          const row = toDelete;
          setToDelete(null);
          if (row?.session) void props.onDeleteSession(row.session);
          else if (row) void props.onRemoveStates([row.id]);
        }}
      />
      <ConfirmDialog
        open={Boolean(toRemove)}
        title={`Remove “${toRemove?.name ?? ''}” from the list?`}
        message="Its conversations leave this list. The folder and its files stay on your disk."
        confirmLabel="Remove"
        onCancel={() => setToRemove(null)}
        onConfirm={() => {
          const group = toRemove;
          setToRemove(null);
          if (group) void props.onRemoveStates(group.rows.map((entry) => entry.id));
        }}
      />
    </aside>
  );
}
