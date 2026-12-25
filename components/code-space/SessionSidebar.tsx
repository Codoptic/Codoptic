'use client';

import { Archive, CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleSlash, Ellipsis, FolderInput, FolderOpen, GitBranch, LoaderCircle, PackagePlus, PanelLeftClose, Pencil, Search, SquarePen, Trash2, type LucideIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button, IconButton, Menu } from '@/components/ui';
import type { CodeSpaceAgentSession, CodeSpaceProject } from '@/lib/code-space/core';

type Look = { icon: LucideIcon; word: string; className: string };

/** One icon, one word and one colour for where a conversation stands. */
export function sessionLook(session: CodeSpaceAgentSession, running: boolean): Look {
  if (session.archived) return { icon: Archive, word: 'Archived', className: 'text-ink-500' };
  if (session.diffConfirmation || session.status === 'blocked' || (!running && session.clarifyingQuestions?.length)) return { icon: CircleHelp, word: 'Needs you', className: 'text-warn' };
  if (running) return { icon: LoaderCircle, word: 'Working', className: 'text-accent motion-safe:animate-spin' };
  if (session.status === 'interrupted') return { icon: CircleSlash, word: 'Cut off', className: 'text-warn' };
  if (session.runtimeStatus === 'failed') return { icon: CircleAlert, word: 'Failed', className: 'text-danger' };
  if (session.runtimeStatus === 'cancelled') return { icon: CircleSlash, word: 'Stopped', className: 'text-ink-500' };
  if (session.runtimeStatus === 'needs_review') return { icon: CircleHelp, word: 'Needs review', className: 'text-warn' };
  if (session.messages.length) return { icon: CircleCheck, word: 'Finished', className: 'text-accent-cool' };
  return { icon: CircleDashed, word: 'New', className: 'text-ink-500' };
}

const DAY = 86_400_000;

function dayGroup(at: number, now: number): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (at >= midnight) return 'Today';
  if (at >= midnight - DAY) return 'Yesterday';
  if (at >= midnight - 6 * DAY) return 'This week';
  return 'Older';
}

function whenText(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  if (dayGroup(at, now) === 'Today') return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (now - at < 7 * DAY) return new Date(at).toLocaleDateString([], { weekday: 'short' });
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export interface SessionSidebarProps {
  width: number | string;
  projects: CodeSpaceProject[];
  activeProject: CodeSpaceProject | null;
  sessions: CodeSpaceAgentSession[];
  activeSessionId: string | null;
  runningSessionId: string | null;
  onSelectProject: (id: string) => void;
  onOpenFolder: () => void;
  onCloneRepository: () => void;
  onFreshStart: () => void;
  onRenameProject: (project: CodeSpaceProject) => void;
  onRemoveProject: (project: CodeSpaceProject) => void;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (session: CodeSpaceAgentSession) => void;
  onDeleteSession: (session: CodeSpaceAgentSession) => void | Promise<void>;
  onClose: () => void;
}

/** The project and its conversations. */
export function SessionSidebar(props: SessionSidebarProps) {
  const { projects, activeProject, sessions, activeSessionId, runningSessionId } = props;
  const [filter, setFilter] = useState('');
  const [toDelete, setToDelete] = useState<CodeSpaceAgentSession | null>(null);
  const now = Date.now();
  const groups = useMemo(() => {
    const wanted = filter.trim().toLowerCase();
    const shown = sessions
      .filter((session) => !wanted || session.title.toLowerCase().includes(wanted) || session.messages.some((message) => message.role === 'user' && message.content.toLowerCase().includes(wanted)))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const byDay = new Map<string, CodeSpaceAgentSession[]>();
    for (const session of shown) {
      const day = dayGroup(session.updatedAt, Date.now());
      byDay.set(day, [...(byDay.get(day) ?? []), session]);
    }
    return [...byDay];
  }, [sessions, filter]);

  return (
    <aside aria-label="Conversations" style={{ width: props.width }} className="flex min-h-0 shrink-0 flex-col bg-ink-900">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-ink-700 pl-2 pr-1.5">
        <Menu
          label="Projects"
          align="start"
          width={290}
          items={[
            ...projects.map((project) => ({ id: project.id, label: project.name, hint: project.rootPath, icon: project.sourceType === 'github' ? GitBranch : FolderOpen, checked: project.id === activeProject?.id, onSelect: () => props.onSelectProject(project.id) })),
            { id: 'open', label: 'Open a folder', icon: FolderInput, tone: 'go' as const, separated: projects.length > 0, onSelect: props.onOpenFolder },
            { id: 'clone', label: 'Clone from GitHub', icon: GitBranch, tone: 'go' as const, onSelect: props.onCloneRepository },
            { id: 'fresh', label: 'Start something new', icon: PackagePlus, tone: 'go' as const, onSelect: props.onFreshStart },
            ...(activeProject
              ? [
                  { id: 'rename', label: 'Rename this project', hint: 'Renames its folder on disk', icon: Pencil, tone: 'change' as const, separated: true, onSelect: () => props.onRenameProject(activeProject) },
                  { id: 'remove', label: 'Remove this project', icon: Trash2, tone: 'stop' as const, onSelect: () => props.onRemoveProject(activeProject) },
                ]
              : []),
          ]}
          trigger={(menu) => (
            <button {...menu} type="button" className="ui-target flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-semibold text-ink-100 hover:bg-ink-800">
              <FolderOpen size={16} aria-hidden className="shrink-0 text-accent-warm" />
              <span className="truncate">{activeProject?.name ?? 'Open a project'}</span>
              <Ellipsis size={16} aria-hidden className="ml-auto shrink-0 text-ink-500" />
            </button>
          )}
        />
        <IconButton icon={SquarePen} label="New conversation" tone="go" side="bottom" disabled={!activeProject} onClick={props.onNewSession} />
        <IconButton icon={PanelLeftClose} label="Hide conversations" shortcut="⌘B" side="bottom" onClick={props.onClose} />
      </div>
      {activeProject?.git?.branch && (
        <p className="flex h-8 shrink-0 items-center gap-1.5 border-b border-ink-700 px-4 text-[13px] text-ink-400">
          <GitBranch size={14} aria-hidden />
          <span className="truncate font-mono">{activeProject.git.branch}</span>
          <span className="ml-auto shrink-0 tabular-nums">{activeProject.git.changedFiles ? `${activeProject.git.changedFiles} changed` : 'no changes'}</span>
        </p>
      )}
      {sessions.length > 6 && (
        <label className="relative m-2 mb-0 block shrink-0">
          <Search size={14} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-500" />
          <input value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Find a conversation" placeholder="Find a conversation" className="h-9 w-full rounded-md border border-ink-700 bg-ink-950 pl-8 pr-2 text-[13px] text-ink-100 placeholder:text-ink-500" />
        </label>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {sessions.length === 0 ? (
          <div className="px-2 py-6 text-[13px] leading-5 text-ink-400">
            <p>{activeProject ? 'No conversations yet. Say what you want done and the agent starts.' : 'Open a project first. The agent works inside its folder.'}</p>
            {!activeProject && <Button icon={FolderInput} tone="go" filled className="mt-3" onClick={props.onOpenFolder}>Open a folder</Button>}
          </div>
        ) : groups.length === 0 ? (
          <p className="px-2 py-6 text-[13px] text-ink-400">No conversation matches “{filter}”.</p>
        ) : (
          groups.map(([day, items]) => (
            <section key={day} aria-label={day} className="mb-3">
              <h3 className="px-2 pb-1 text-[13px] text-ink-500">{day}</h3>
              <ul>
                {items.map((session) => {
                  const active = session.id === activeSessionId;
                  const look = sessionLook(session, session.id === runningSessionId);
                  return (
                    <li key={session.id} className={`group flex items-center rounded-md ${active ? 'bg-accent/15' : 'hover:bg-ink-800'}`}>
                      <button type="button" onClick={() => props.onSelectSession(session.id)} aria-current={active ? 'true' : undefined} className="ui-row flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left">
                        <look.icon size={16} strokeWidth={1.9} aria-label={look.word} role="img" className={`shrink-0 ${look.className}`} />
                        <span className={`min-w-0 flex-1 truncate text-[13px] ${active ? 'font-semibold text-ink-100' : 'text-ink-200'}`}>{session.title}</span>
                        <time dateTime={new Date(session.updatedAt).toISOString()} className="shrink-0 text-[13px] tabular-nums text-ink-500">{whenText(session.updatedAt, now)}</time>
                      </button>
                      <Menu
                        label={`Actions for ${session.title}`}
                        width={190}
                        items={[
                          { id: 'rename', label: 'Rename', icon: Pencil, tone: 'change', onSelect: () => props.onRenameSession(session) },
                          { id: 'delete', label: 'Delete', icon: Trash2, tone: 'stop', onSelect: () => setToDelete(session) },
                        ]}
                        trigger={(menu) => (
                          <button {...menu} type="button" aria-label={`Actions for ${session.title}`} className="ui-target flex h-9 w-8 shrink-0 items-center justify-center rounded-md text-ink-500 hover:text-ink-100">
                            <Ellipsis size={16} aria-hidden />
                          </button>
                        )}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
      <ConfirmDialog
        open={Boolean(toDelete)}
        title={`Delete “${toDelete?.title ?? ''}”?`}
        message="The conversation is removed for good. Files in the project are not changed."
        confirmLabel="Delete conversation"
        onCancel={() => setToDelete(null)}
        onConfirm={() => {
          const session = toDelete;
          setToDelete(null);
          if (session) void props.onDeleteSession(session);
        }}
      />
    </aside>
  );
}
