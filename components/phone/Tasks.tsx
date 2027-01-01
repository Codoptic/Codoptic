'use client';

import { ArrowLeft, ArrowUp, ChevronRight, MessageSquareText, Square } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Dialog, IconButton } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { followTaskDetail } from '@/lib/code-space/client/followTaskDetail';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import type { TeamCard, TeamCardMember } from '@/lib/code-space/runtime/team/teamCard';
import { MEMBER_STATE, MEMBER_WORD, memberLine, memberName, startedByWord, teamSummary, unreadWord } from '@/components/code-space/teamCardLines';
import { send } from './connection';
import { ago, useNow, Words } from './parts';

/** One helper or command that is at work, as the Mac's task board lists it. */
export interface TaskItem { id: string; kind: 'helper' | 'command' | 'run'; title: string; by?: string; note?: string; startedAt: number; canStop: boolean }
interface Board { running: TaskItem[]; finished?: TaskItem[]; team?: TeamCard }
interface TaskStep { kind: 'said' | 'did'; text: string; detail?: string; failed?: boolean }
interface TaskDetail { text?: string; steps?: TaskStep[]; report?: string }

/** What the conversation has at work, and what finished, read again now and then while the page is open and visible. */
export function useTasks(runId: string, live: boolean): { running: TaskItem[]; finished: TaskItem[]; team?: TeamCard; reload: () => void } {
  const [board, setBoard] = useState<Board>({ running: [], finished: [] });
  const load = useCallback(() => {
    fetch(`/api/phone/runs/${encodeURIComponent(runId)}/tasks`).then((answer) => (answer.ok ? answer.json() : null)).then((value: Board | null) => value && setBoard({ running: value.running, finished: value.finished ?? [], team: value.team }), () => undefined);
  }, [runId]);
  useEffect(() => {
    load();
    if (!live) return;
    const timer = setInterval(() => { if (!document.hidden) load(); }, 10_000);
    return () => clearInterval(timer);
  }, [live, load]);
  return { running: board.running, finished: board.finished ?? [], team: board.team, reload: load };
}

const KIND = { helper: 'Helper', command: 'Command', run: 'Work' } as const;

/** A quiet row above the message box while something is at work, or after a helper has finished. Hidden when nothing is. */
export function TasksRow({ count, finished = 0, onOpen }: { count: number; finished?: number; onOpen: () => void }) {
  if (!count && !finished) return null;
  const label = count
    ? (count === 1 ? '1 helper or command at work' : `${count} helpers or commands at work`)
    : (finished === 1 ? '1 finished helper or command' : `${finished} finished helpers or commands`);
  return (
    <button type="button" onClick={onOpen} className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-ink-700 px-3 text-left text-sm text-ink-200 active:bg-ink-800">
      <MessageSquareText size={16} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronRight size={16} aria-hidden className="shrink-0 text-ink-400" />
    </button>
  );
}

/** One helper's conversation, read again while it works. */
function HelperTalk({ runId, task, live }: { runId: string; task: TaskItem; live: boolean }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    const url = `/api/phone/runs/${encodeURIComponent(runId)}/tasks?task=${encodeURIComponent(task.id)}`;
    const look = () => {
      fetch(url)
        .then(async (answer) => {
          if (!answer.ok) throw new Error(((await answer.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? 'That conversation could not be read.');
          return answer.json() as Promise<TaskDetail>;
        })
        .then((value) => { if (!gone) { setDetail(value); setProblem(null); } }, (error: Error) => { if (!gone) setProblem(error.message); });
    };
    void followTaskDetail(`${url}&stream=1`, (value) => { if (!gone) { setDetail(value); setProblem(null); } }, abort.signal)
      .then((kind) => {
        if (gone) return;
        look();
        timer = live && task.canStop ? setInterval(() => { if (!document.hidden) look(); }, 500) : undefined;
      }, (error: Error) => {
        if (gone || abort.signal.aborted) return;
        setProblem(error.message);
        look();
        timer = live && task.canStop ? setInterval(() => { if (!document.hidden) look(); }, 500) : undefined;
      });
    return () => { gone = true; abort.abort(); clearInterval(timer); };
  }, [runId, task.id, task.canStop, live]);
  const lastStep = detail?.steps?.at(-1);
  const progress = `${detail?.steps?.length ?? 0}:${lastStep?.kind ?? ''}:${lastStep?.text.length ?? 0}:${detail?.report?.length ?? 0}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!live || !task.canStop || task.kind !== 'helper') return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [live, task.canStop, task.kind, progress]);
  return (
    <div className="space-y-3">
      {problem && <p role="alert" className="text-sm text-danger">{problem}</p>}
      {!detail && !problem && <p className="text-ink-400">Looking…</p>}
      {task.kind === 'helper' && detail?.text && (
        <details>
          <summary className="min-h-11 cursor-pointer text-sm text-ink-400">What it was asked</summary>
          <div className="mt-1 break-words border-l border-ink-700 pl-3 text-sm leading-5 text-ink-400"><Words text={detail.text} asTyped /></div>
        </details>
      )}
      <ol className="space-y-3">
        {detail?.steps?.map((step, index) => (
          <li key={index}>
            {step.kind === 'said' ? <Words text={step.text} /> : (
              <div>
                <p className={`break-words text-[13px] leading-5 ${step.failed ? 'text-warn' : 'text-ink-400'}`}>{step.text}</p>
                {step.detail && (
                  <details>
                    <summary className="min-h-11 cursor-pointer text-[13px] leading-5 text-ink-400">What it returned</summary>
                    <pre className="mt-1 whitespace-pre-wrap break-words border-l border-ink-700 pl-3 font-mono text-[13px] leading-5 text-ink-400">{step.detail}</pre>
                  </details>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {detail && task.kind !== 'helper' && <pre className="whitespace-pre-wrap break-words font-mono text-[13px] leading-5 text-ink-200">{detail.text?.trim() || (live ? 'Nothing yet.' : 'It left no output.')}</pre>}
      {live && takingAWhile && <p role="status" className="text-ink-400">The model is taking a while. You can stop it.</p>}
      {detail && task.kind === 'helper' && !takingAWhile && !detail.steps?.length && <p className="text-ink-400">It has not said or done anything yet.</p>}
      {detail?.report && !task.canStop && <div className="border-t border-ink-700 pt-3"><Words text={detail.report} /></div>}
    </div>
  );
}

/** Each one at work or finished: its name, what it does, how long it has run, and Stop for that one. A helper opens as a conversation. */
export function TasksSheet({ runId, tasks, finished = [], live, team, onClose, onSaid, reload }: { runId: string; tasks: TaskItem[]; finished?: TaskItem[]; live: boolean; team?: TeamCard; onClose: () => void; onSaid: (result: ActResult) => void; reload: () => void }) {
  const now = useNow(15_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  const [open, setOpen] = useState<TaskItem | null>(null);
  const [askTeam, setAskTeam] = useState(false);
  // A team's helpers are listed in its card, not a second time below it.
  const inTeam = new Set(team?.members.map((member) => member.id));
  const rest = tasks.filter((task) => !inTeam.has(task.id));
  const restFinished = finished.filter((task) => !inTeam.has(task.id));
  const names = Object.fromEntries((team?.members ?? []).map((member) => [member.helperId, member.role]));
  const teamStop = async () => {
    setAskTeam(false);
    setBusy('team');
    setError(null);
    for (const member of team?.members ?? []) {
      if (!member.canStop) continue;
      const result = await send('act', { do: 'task_stop', runId, task: member.id });
      if (result.ok) onSaid(result);
      else setError(result.said);
    }
    setBusy(null);
    reload();
  };
  const tell = async () => {
    if (!note) return;
    setBusy(note.id);
    setError(null);
    const result = await send('act', { do: 'task_note', runId, task: note.id, text: note.text.trim() });
    setBusy(null);
    if (!result.ok) return setError(result.said);
    setNote(null);
    onSaid(result);
  };
  const stop = async (task: TaskItem) => {
    setBusy(task.id);
    setError(null);
    const result = await send('act', { do: 'task_stop', runId, task: task.id });
    setBusy(null);
    if (result.ok) onSaid(result);
    else setError(result.said);
    reload();
  };
  if (open) {
    return (
      <Dialog title={open.title} description={`${KIND[open.kind]}${open.by ? `, ${open.by}` : ''}.`} onClose={onClose}>
        <div className="mb-3 flex items-center gap-1">
          <IconButton icon={ArrowLeft} label="Back to the list" tip="Back to the list" className="!h-11 !w-11" onClick={() => setOpen(null)} />
          {open.canStop && <IconButton icon={Square} tone="stop" label={`Stop: ${open.title}`} tip="Stop it" className="!h-11 !w-11" busy={busy === open.id} disabled={!live || busy !== null} onClick={() => void stop(open)} />}
        </div>
        <HelperTalk runId={runId} task={open} live={live} />
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </Dialog>
    );
  }
  const memberItem = (member: TeamCardMember, title: string): TaskItem => ({ id: member.id, kind: 'helper', title, by: member.role, note: memberLine(member), startedAt: team?.startedAt ?? 0, canStop: member.canStop });
  return (
    <Dialog title="At work" description="Helpers and commands this conversation started. Open a helper to read it as a conversation. Stop any one of them." onClose={onClose}>
      {tasks.length === 0 && finished.length === 0 && !team && <p className="text-base text-ink-300">Nothing is at work now.</p>}
      {team && (
        <section aria-label="Team" className="mb-4">
          <div className="flex min-h-11 items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="break-words text-base font-medium leading-6 text-ink-100">{team.title}</p>
              <p className="text-[13px] leading-5 text-ink-400">{teamSummary(team.members.length, team.working)}{team.unread ? ` · ${unreadWord(team.unread)}` : ''}</p>
            </div>
            {team.stoppable > 0 && <IconButton icon={Square} tone="stop" label="Stop team" tip="Stop this team's helpers. Their changes stay" className="!h-11 !w-11 shrink-0" busy={busy === 'team'} disabled={!live || busy !== null} onClick={() => setAskTeam(true)} />}
          </div>
          <ul className="divide-y divide-ink-700">
            {team.members.map((member) => {
              const title = memberName(member, [...tasks, ...finished].find((task) => task.id === member.id)?.title);
              const item = memberItem(member, title);
              const word = MEMBER_WORD[member.state];
              return (
                <li key={member.id} className={`py-3 ${member.startedBy ? 'pl-6' : ''}`}><div className="flex items-start gap-2">
                  <button type="button" onClick={() => setOpen(item)} className="flex min-h-11 min-w-0 flex-1 items-start gap-2 text-left">
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-base leading-6 text-ink-100">{title}</span>
                      <span className="block break-words text-[13px] leading-5 text-ink-400">{word}, {member.role}.{member.unread ? ` ${unreadWord(member.unread)}.` : ''}</span>
                      {startedByWord(member, team.members) && <span className="block break-words text-[13px] leading-5 text-ink-400">{startedByWord(member, team.members)}.</span>}
                      {memberLine(member) && <span className="block break-words text-[13px] leading-5 text-ink-300">{memberLine(member)}</span>}
                    </span>
                    <ChevronRight size={16} aria-hidden className="mt-1.5 shrink-0 text-ink-500" />
                  </button>
                  {member.canMessage && <IconButton icon={MessageSquareText} label={`Tell ${member.role} something`} tip="Tell it something" pressed={note?.id === member.id} className="!h-11 !w-11 shrink-0" disabled={!live || busy !== null} onClick={() => setNote(note?.id === member.id ? null : { id: member.id, text: '' })} />}
                  {member.canStop && <IconButton icon={Square} tone="stop" label={`Stop: ${member.role}`} tip="Stop it" className="!h-11 !w-11 shrink-0" busy={busy === member.id} disabled={!live || busy !== null} onClick={() => void stop(item)} />}
                </div>
                  {note?.id === member.id && (
                    <form className="mt-2 flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (note.text.trim()) void tell(); }}>
                      <input autoFocus value={note.text} maxLength={4_000} aria-label="Your note" placeholder="It reads this at its next step" onChange={(event) => setNote({ id: member.id, text: event.target.value })} className="h-11 min-w-0 flex-1 rounded-xl border border-ink-600 bg-ink-950 px-3.5 text-base text-ink-100 placeholder:text-ink-400" />
                      <IconButton icon={ArrowUp} type="submit" tone="go" filled label="Send the note" tip="Send the note" className="!h-11 !w-11" busy={busy === member.id} disabled={!note.text.trim()} />
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
          <ConfirmDialog open={askTeam} title={`Stop ${team.stoppable} ${team.stoppable === 1 ? 'helper' : 'helpers'} in this team?`} message="Their changes so far stay, and each keeps what it said. The other helpers, the run and other conversations go on." confirmLabel="Stop the team" onCancel={() => setAskTeam(false)} onConfirm={() => void teamStop()} />
        </section>
      )}
      <ul className="divide-y divide-ink-700">
        {rest.map((task) => (
          <li key={task.id} className="py-3"><div className="flex items-start gap-2">
            <button type="button" onClick={() => setOpen(task)} className="flex min-h-11 min-w-0 flex-1 items-start gap-2 text-left">
              <span className="min-w-0 flex-1">
                <span className="block break-words text-base leading-6 text-ink-100">{task.title}</span>
                <span className="block text-[13px] leading-5 text-ink-400">{KIND[task.kind]}{task.by ? `, ${task.by}` : ''}. Working, started {ago(task.startedAt, now)}.</span>
                {task.note && <span className="block break-words text-[13px] leading-5 text-ink-300">{task.note}</span>}
              </span>
              <ChevronRight size={16} aria-hidden className="mt-1.5 shrink-0 text-ink-500" />
            </button>
            {task.kind === 'helper' && task.canStop && <IconButton icon={MessageSquareText} label={`Tell ${task.title} something`} tip="Tell it something" pressed={note?.id === task.id} className="!h-11 !w-11 shrink-0" disabled={!live || busy !== null} onClick={() => setNote(note?.id === task.id ? null : { id: task.id, text: '' })} />}
            {task.canStop && <IconButton icon={Square} tone="stop" label={`Stop: ${task.title}`} tip="Stop it" className="!h-11 !w-11 shrink-0" busy={busy === task.id} disabled={!live || busy !== null} onClick={() => void stop(task)} />}
          </div>
            {note?.id === task.id && (
              <form className="mt-2 flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (note.text.trim()) void tell(); }}>
                <input autoFocus value={note.text} maxLength={4_000} aria-label="Your note" placeholder="It reads this at its next step" onChange={(event) => setNote({ id: task.id, text: event.target.value })} className="h-11 min-w-0 flex-1 rounded-xl border border-ink-600 bg-ink-950 px-3.5 text-base text-ink-100 placeholder:text-ink-400" />
                <IconButton icon={ArrowUp} type="submit" tone="go" filled label="Send the note" tip="Send the note" className="!h-11 !w-11" busy={busy === task.id} disabled={!note.text.trim()} />
              </form>
            )}
          </li>
        ))}
      </ul>
      {restFinished.length > 0 && (
        <>
          <p className="mt-3 text-[13px] leading-5 text-ink-400">Finished {restFinished.length}</p>
          <ul className="divide-y divide-ink-700">
            {restFinished.map((task) => (
              <li key={task.id} className="py-3">
                <button type="button" onClick={() => setOpen(task)} className="flex min-h-11 w-full items-start gap-2 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-base leading-6 text-ink-100">{task.title}</span>
                    <span className="block text-[13px] leading-5 text-ink-400">{KIND[task.kind]}{task.by ? `, ${task.by}` : ''}. Finished.</span>
                  </span>
                  <ChevronRight size={16} aria-hidden className="mt-1.5 shrink-0 text-ink-500" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </Dialog>
  );
}
