'use client';

import { ArrowUp, Bot, ChevronRight, CircleCheck, CircleSlash, CircleX, ExternalLink, ListTodo, LoaderCircle, MessageSquare, SquareTerminal, Square, Unplug, Workflow, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorLine, IconButton } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import type { TaskDetail, TaskRow, TaskState } from '@/lib/code-space/runtime/taskBoard';
import type { TeamCard, TeamCardMember } from '@/lib/code-space/runtime/team/teamCard';
import { SLOW_REPLY_MS } from './workspace/runStatus';
import { MEMBER_STATE, memberLine, memberName, startedByWord, teamSummary, unreadWord } from './teamCardLines';
import type { Tasks } from './useTasks';

const KIND: Record<TaskRow['kind'], { icon: LucideIcon; word: string }> = {
  helper: { icon: Bot, word: 'Helper' },
  command: { icon: SquareTerminal, word: 'Command' },
  run: { icon: Workflow, word: 'Run' },
  item: { icon: ListTodo, word: 'Task' },
};
const STATE: Record<TaskState, { icon: LucideIcon; tone: string; word: string }> = {
  running: { icon: LoaderCircle, tone: 'text-accent-warm', word: 'Working' },
  waiting: { icon: CircleSlash, tone: 'text-ink-400', word: 'Waiting' },
  done: { icon: CircleCheck, tone: 'text-accent-cool', word: 'Done' },
  failed: { icon: CircleX, tone: 'text-danger', word: 'Failed' },
  stopped: { icon: CircleSlash, tone: 'text-ink-400', word: 'Stopped' },
  lost: { icon: Unplug, tone: 'text-warn', word: 'Stopped by a restart' },
};

/** `47m 29s`, as short as it can be said and still move while it is watched. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/** What one task has said and done. It is read again while the task works, and follows the end unless the reader scrolled up. */
function Detail({ task, tasks, onOpenConversation, items, names }: { task: TaskRow; tasks: Tasks; onOpenConversation?: (sessionId: string) => void; items?: string[]; names?: Record<string, string> }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [sentError, setSentError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { read, follow: followTask } = tasks;
  const live = task.state === 'running';
  useEffect(() => {
    let gone = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    const look = () => void read(task.id).then((next) => { if (!gone) { setDetail(next); setProblem(null); } }, (error: Error) => { if (!gone) setProblem(error.message); });
    const startPoll = () => {
      look();
      timer = live ? setInterval(look, 500) : undefined;
    };
    if (followTask && live) {
      void followTask(task.id, (next) => { if (!gone) { setDetail(next); setProblem(null); } }, abort.signal)
        .then((kind) => { if (!gone && (kind === 'json' || live)) startPoll(); }, (error: Error) => { if (!gone && !abort.signal.aborted) { setProblem(error.message); startPoll(); } });
    } else startPoll();
    return () => {
      gone = true;
      abort.abort();
      clearInterval(timer);
    };
  }, [read, followTask, task.id, live]);
  useEffect(() => {
    if (box.current && live && follow.current) box.current.scrollTop = box.current.scrollHeight;
  }, [detail, live]);
  const lastStep = detail?.steps?.at(-1);
  const progress = `${detail?.steps?.length ?? 0}:${lastStep?.kind ?? ''}:${lastStep?.text.length ?? 0}:${detail?.report?.length ?? 0}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!live || task.kind !== 'helper') return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [live, task.kind, progress]);

  return (
    <div className="space-y-2 px-3 pb-3 pl-9">
      <ErrorLine message={problem} />
      {!detail && !problem && <p className="text-ink-400">Looking…</p>}
      {detail && (
        <div ref={box} tabIndex={0} role="region" aria-label={`What ${task.title} did`} onScroll={(event) => { const at = event.currentTarget; follow.current = at.scrollHeight - at.scrollTop - at.clientHeight < 40; }} className="max-h-[50dvh] overflow-auto rounded-md bg-ink-950 p-3">
          {task.kind === 'helper' ? (
            <>
              <details>
                <summary className="ui-row cursor-pointer text-ink-400 hover:text-ink-100">What it was asked</summary>
                <div className="mt-1 break-words border-l border-ink-700 pl-3 text-ink-400"><MarkdownRenderer markdown={detail.text ?? task.title} className="text-ink-400" contentClassName="text-[13px] leading-5" asTyped /></div>
              </details>
              {task.files?.length ? <p className="mt-1 break-words font-mono text-ink-400">Writes {task.files.join(', ')}</p> : null}
              <ol className="mt-3 space-y-2">
                {detail.steps?.map((step, index) => (
                  <li key={index}>
                    {step.kind === 'said' ? <MarkdownRenderer markdown={step.text} className="text-ink-100" contentClassName="text-[13px] leading-5" /> : (
                      <div>
                        <p className={`break-words ${step.failed ? 'text-warn' : 'text-ink-400'}`}>{step.text}</p>
                        {step.detail && (
                          <details>
                            <summary className="ui-row cursor-pointer text-ink-400 hover:text-ink-100">What it returned</summary>
                            <pre className="mt-1 whitespace-pre-wrap break-words border-l border-ink-700 pl-3 font-mono text-ink-400">{step.detail}</pre>
                          </details>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              {items?.length ? <div className="mt-3 border-t border-ink-700 pt-3"><p className="mb-1 font-medium text-ink-100">Its items</p><ul className="list-disc space-y-0.5 break-words pl-5 text-ink-200">{items.map((item, index) => <li key={index}>{item}</li>)}</ul></div> : null}
              {detail.mail?.length ? <div className="mt-3 border-t border-ink-700 pt-3"><p className="mb-1 font-medium text-ink-100">Messages with the team</p><ul className="space-y-2">{detail.mail.map((mail, index) => <li key={index} className="break-words"><span className="text-ink-400">{mail.to === task.id.slice(task.id.lastIndexOf('/') + 1) ? 'To it' : 'From it'}{mail.state === 'queued' ? ', not read yet' : ''}, {(mail.to === task.id.slice(task.id.lastIndexOf('/') + 1) ? names?.[mail.from] : names?.[mail.to]) ?? 'a helper'}: </span><span className="text-ink-200">{mail.text}</span></li>)}</ul></div> : null}
              {detail.report && !live && <div className="mt-3 border-t border-ink-700 pt-3"><p className="mb-1 font-medium text-ink-100">Its report</p><MarkdownRenderer markdown={detail.report} className="text-ink-200" contentClassName="text-[13px] leading-5" /></div>}
              {live && takingAWhile && <p role="status" className="mt-2 text-ink-400">The model is taking a while. You can stop it.</p>}
              {live && !takingAWhile && !detail.steps?.length && <p className="mt-2 text-ink-400">It has not said or done anything yet.</p>}
            </>
          ) : <pre className="whitespace-pre-wrap break-words font-mono text-ink-200">{detail.text?.trim() || (task.kind === 'run' ? 'It works in a conversation of its own.' : live ? 'Nothing yet.' : 'It left no output.')}</pre>}
        </div>
      )}
      {task.kind === 'run' && task.sessionId && onOpenConversation && <IconButton icon={ExternalLink} tone="go" size="sm" label="Open its conversation" tip="Open its conversation" onClick={() => onOpenConversation(task.sessionId!)} />}
      {task.canMessage && (
        <form
          className="flex items-center gap-1 rounded-lg border border-ink-700 bg-ink-900 pl-3 pr-1 focus-within:border-accent"
          onSubmit={(event) => {
            event.preventDefault();
            setSentError(null);
            void tasks.message(task.id, note).then((text) => { setNote(''); setSent(text); }, (error: Error) => { setSent(null); setSentError(error.message); });
          }}
        >
          <MessageSquare size={16} aria-hidden className="shrink-0 text-accent-warm" />
          <input aria-label="Note for this task" value={note} maxLength={4000} onChange={(event) => setNote(event.target.value)} placeholder="Tell it something. It reads this at its next step" className="h-10 min-w-0 flex-1 bg-transparent px-1 text-ink-100 placeholder:text-ink-500 focus:outline-none" />
          <IconButton icon={ArrowUp} type="submit" tone="go" size="sm" label="Send the note" tip="Send the note" disabled={!note.trim()} />
        </form>
      )}
      {sent && <p role="status" className="text-ink-400">{sent}</p>}
      <ErrorLine message={sentError} />
    </div>
  );
}

function Row({ task, tasks, now, open, onToggle, onOpenConversation, items, names, nested }: { task: TaskRow; tasks: Tasks; now: number; open: boolean; onToggle: () => void; onOpenConversation?: (sessionId: string) => void; items?: string[]; names?: Record<string, string>; nested?: boolean }) {
  const [stopping, setStopping] = useState(false);
  const kind = KIND[task.kind];
  const state = STATE[task.state];
  const took = clock((task.endedAt ?? now) - task.startedAt);
  return (
    <li className="border-b border-ink-700 last:border-b-0">
      <div className={`flex items-center gap-1 pr-1.5 hover:bg-ink-850 ${nested ? 'pl-4' : ''}`}>
        <button type="button" aria-expanded={open} onClick={onToggle} className="ui-row flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 text-left">
          <span className="relative shrink-0" title={kind.word}>
            <kind.icon size={18} strokeWidth={1.9} aria-label={kind.word} className="text-ink-400" />
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block truncate text-ink-100 ${task.kind === 'command' ? 'font-mono' : ''}`} title={task.title}>{task.title}</span>
            <span className="flex min-w-0 items-center gap-1.5 text-ink-400">
              <state.icon size={14} aria-hidden className={`shrink-0 ${state.tone} ${task.state === 'running' ? 'motion-safe:animate-spin' : ''}`} />
              <span className="min-w-0 truncate">{[state.word, task.by, task.note].filter(Boolean).join(' · ')}</span>
            </span>
          </span>
          <span className="shrink-0 tabular-nums text-ink-400">{took}</span>
          <ChevronRight size={14} aria-hidden className={`shrink-0 text-ink-500 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
        </button>
        {task.canStop && <IconButton icon={Square} tone="stop" size="sm" busy={stopping} label={`Stop: ${task.title}`} tip={task.kind === 'helper' ? 'Stop it. Its changes stay' : 'Stop it'} onClick={() => { setStopping(true); void tasks.stop(task.id).finally(() => setStopping(false)); }} />}
      </div>
      {open && <Detail task={task} tasks={tasks} onOpenConversation={onOpenConversation} items={items} names={names} />}
    </li>
  );
}

/** A team member as a row: the pane's own row, with the card's line for what it does, waits for, or how it ended. */
function memberRow(member: TeamCardMember, row: TaskRow | undefined, startedAt: number, from?: string): TaskRow {
  const line = [from, memberLine(member), member.unread ? unreadWord(member.unread) : ''].filter(Boolean).join(' · ');
  return {
    ...(row ?? { id: member.id, kind: 'helper' as const, title: member.role, state: MEMBER_STATE[member.state], startedAt, canStop: false }),
    // One item says what it does in fewer words than the whole instruction, which is in the opened row.
    title: memberName(member, row?.title),
    by: member.role,
    note: line || undefined,
    canStop: member.canStop,
    canMessage: member.canMessage,
  };
}

/** The team: its title, how many helpers and how many work, one row per member, and Stop team for this team's helpers only. */
function TeamSection({ team, rows, tasks, now, open, onToggle, onOpenConversation }: { team: TeamCard; rows: TaskRow[]; tasks: Tasks; now: number; open: string | null; onToggle: (id: string) => void; onOpenConversation?: (sessionId: string) => void }) {
  const [asked, setAsked] = useState(false);
  const names = Object.fromEntries(team.members.map((member) => [member.helperId, member.role]));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const stopAll = () => { setAsked(false); for (const member of team.members) if (member.canStop) void tasks.stop(member.id); };
  return (
    <section aria-label="Team" className="border-b border-ink-700 pb-1">
      <div className="flex min-h-11 items-center gap-2 pl-4 pr-2 pt-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-medium text-ink-100" title={team.title}>{team.title}</h3>
          <p className="text-ink-400">{teamSummary(team.members.length, team.working)}{team.unread ? ` · ${unreadWord(team.unread)}` : ''}</p>
        </div>
        {team.stoppable > 0 && <IconButton icon={Square} tone="stop" size="sm" label="Stop team" tip="Stop this team's helpers. Their changes stay" onClick={() => setAsked(true)} />}
      </div>
      <ul>
        {team.members.map((member) => {
          const row = memberRow(member, byId.get(member.id), team.startedAt, startedByWord(member, team.members));
          return <Row key={member.id} task={row} tasks={tasks} now={now} open={open === member.id} onToggle={() => onToggle(member.id)} onOpenConversation={onOpenConversation} items={member.items} names={names} nested={Boolean(member.startedBy)} />;
        })}
      </ul>
      <ConfirmDialog open={asked} title={`Stop ${team.stoppable} ${team.stoppable === 1 ? 'helper' : 'helpers'} in this team?`} message="Their changes so far stay, and each keeps what it said. The other helpers, the run and other conversations go on." confirmLabel="Stop the team" onCancel={() => setAsked(false)} onConfirm={stopAll} />
    </section>
  );
}

/** Everything this conversation has going beside its own reply: helpers, commands left running and runs it started. */
export function TasksPane({ tasks, onOpenConversation }: { tasks: Tasks; onOpenConversation?: (sessionId: string) => void }) {
  const { running, finished, error, team } = tasks;
  const [open, setOpen] = useState<string | null>(null);
  const [showFinished, setShowFinished] = useState(true);
  const [asked, setAsked] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const moving = running.length > 0;
  useEffect(() => {
    if (!moving) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [moving]);
  // A team's helpers are listed in its card, not a second time below it.
  const inTeam = new Set(team?.members.map((member) => member.id));
  const runningRest = running.filter((task) => !inTeam.has(task.id));
  const finishedRest = finished.filter((task) => !inTeam.has(task.id));
  // The team has its own Stop, so this one counts and stops what is listed below it.
  const stoppable = runningRest.filter((task) => task.canStop).length;
  const toggle = (id: string) => setOpen(open === id ? null : id);
  const list = (rows: TaskRow[]) => <ul>{rows.map((task) => <Row key={task.id} task={task} tasks={tasks} now={now} open={open === task.id} onToggle={() => toggle(task.id)} onOpenConversation={onOpenConversation} />)}</ul>;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto text-[13px] leading-5 text-ink-200">
      {error && <div className="px-4 pt-3"><ErrorLine message={error} /></div>}
      {!running.length && !finished.length && !error && (
        <div className="px-6 py-10 text-center text-ink-400">
          <p className="font-medium text-ink-100">Nothing in the background</p>
          <p className="mt-1">Helpers, commands left running and runs this conversation starts show here. Type /subtask and a job to start one.</p>
        </div>
      )}
      {team && <TeamSection team={team} rows={[...running, ...finished]} tasks={tasks} now={now} open={open} onToggle={toggle} onOpenConversation={onOpenConversation} />}
      {runningRest.length > 0 && (
        <section aria-label="Running tasks" className={team ? 'mt-2' : ''}>
          <div className="flex min-h-10 items-center justify-between pl-4 pr-2">
            <h3 className="font-medium text-ink-400">Running {runningRest.length}</h3>
            {stoppable > 1 && <IconButton icon={Square} tone="stop" size="sm" label="Stop all" tip="Stop every helper, command and run at work" onClick={() => setAsked(true)} />}
          </div>
          {list(runningRest)}
        </section>
      )}
      {finishedRest.length > 0 && (
        <section aria-label="Finished tasks" className={runningRest.length || team ? 'mt-3' : ''}>
          <h3>
            <button type="button" aria-expanded={showFinished} onClick={() => setShowFinished(!showFinished)} className="ui-row flex min-h-10 w-full items-center gap-1.5 pl-4 font-medium text-ink-400 hover:text-ink-100">
              Finished {finishedRest.length}
              <ChevronRight size={14} aria-hidden className={`transition-transform duration-150 ${showFinished ? 'rotate-90' : ''}`} />
            </button>
          </h3>
          {showFinished && list(finishedRest)}
        </section>
      )}
      <ConfirmDialog open={asked} title={`Stop ${stoppable} tasks?`} message={`${runningRest.some((task) => task.kind === 'run') ? 'This includes runs it started in other conversations. ' : ''}Changes already made stay. The agent itself goes on.`} confirmLabel="Stop them" onCancel={() => setAsked(false)} onConfirm={() => { setAsked(false); if (!team) void tasks.stop(); else for (const task of runningRest) if (task.canStop) void tasks.stop(task.id); }} />
    </div>
  );
}
