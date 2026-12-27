'use client';

import { Square, Wrench } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { send } from './connection';
import { ago, useNow } from './parts';

/** One helper or command that is at work, as the Mac's task board lists it. */
export interface TaskItem { id: string; kind: 'helper' | 'command' | 'run'; title: string; by?: string; note?: string; startedAt: number; canStop: boolean }
interface Board { running: TaskItem[] }

/** What the conversation has at work, read again now and then while the page is open and visible. */
export function useTasks(runId: string, live: boolean): { running: TaskItem[]; reload: () => void } {
  const [board, setBoard] = useState<Board>({ running: [] });
  const load = useCallback(() => {
    fetch(`/api/phone/runs/${encodeURIComponent(runId)}/tasks`).then((answer) => (answer.ok ? answer.json() : null)).then((value: Board | null) => value && setBoard({ running: value.running }), () => undefined);
  }, [runId]);
  useEffect(() => {
    load();
    if (!live) return;
    const timer = setInterval(() => { if (!document.hidden) load(); }, 10_000);
    return () => clearInterval(timer);
  }, [live, load]);
  return { running: board.running, reload: load };
}

const KIND = { helper: 'Helper', command: 'Command', run: 'Work' } as const;

/** A quiet row above the message box while something is at work. Hidden when nothing is. */
export function TasksRow({ count, onOpen }: { count: number; onOpen: () => void }) {
  if (!count) return null;
  return (
    <button type="button" onClick={onOpen} className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-ink-700 px-3 text-left text-sm text-ink-200 active:bg-ink-800">
      <Wrench size={16} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate">{count === 1 ? '1 helper or command at work' : `${count} helpers or commands at work`}</span>
      <span className="shrink-0 text-ink-400">Show</span>
    </button>
  );
}

/** Each one at work: its name, what it does, how long it has run, and Stop for that one. */
export function TasksSheet({ runId, tasks, live, onClose, onSaid, reload }: { runId: string; tasks: TaskItem[]; live: boolean; onClose: () => void; onSaid: (result: ActResult) => void; reload: () => void }) {
  const now = useNow(15_000);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = async (task: TaskItem) => {
    setBusy(task.id);
    setError(null);
    const result = await send('act', { do: 'task_stop', runId, task: task.id });
    setBusy(null);
    if (result.ok) onSaid(result);
    else setError(result.said);
    reload();
  };
  return (
    <Dialog title="At work" description="Helpers and commands this conversation started. Stop any one of them." onClose={onClose}>
      {tasks.length === 0 && <p className="text-base text-ink-300">Nothing is at work now.</p>}
      <ul className="divide-y divide-ink-700">
        {tasks.map((task) => (
          <li key={task.id} className="flex items-start gap-3 py-3">
            <span className="min-w-0 flex-1">
              <span className="block break-words text-base leading-6 text-ink-100">{task.title}</span>
              <span className="block text-[13px] leading-5 text-ink-400">{KIND[task.kind]}{task.by ? `, ${task.by}` : ''}. Working, started {ago(task.startedAt, now)}.</span>
              {task.note && <span className="block break-words text-[13px] leading-5 text-ink-300">{task.note}</span>}
            </span>
            {task.canStop && <Button icon={Square} tone="stop" className="min-h-11 shrink-0" busy={busy === task.id} disabled={!live || busy !== null} onClick={() => void stop(task)}>Stop</Button>}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </Dialog>
  );
}
