'use client';

import { Trash2 } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { Task, TicProfile } from '@/lib/tic/types';
import { TASK_WORDS } from './labels';
import { EmptyNote, type Act } from './shared';

const RANK: Record<Task['status'], number> = { needs_you: 0, open: 1, done: 2 };

/** Tasks Tic keeps. Only the person marks one done. */
export function TasksPanel({ tic, tasks, live, act }: { tic: TicProfile; tasks: Task[]; live: boolean; act: Act }) {
  if (tasks.length === 0) {
    return <EmptyNote>No tasks yet. Ask Tic to keep track of something, such as “Add a task to book the car service.”</EmptyNote>;
  }
  const sorted = [...tasks].sort((a, b) => RANK[a.status] - RANK[b.status] || b.updatedAt - a.updatedAt);
  return (
    <ul aria-label="Tasks" className="divide-y divide-ink-700">
      {sorted.map((task) => {
        const done = task.status === 'done';
        return (
          <li key={task.id} className="flex items-start gap-2 py-2.5">
            <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={done}
                disabled={!live}
                onChange={(event) => void act({ do: 'task.done', tic: tic.id, id: task.id, done: event.target.checked })}
                className="mt-3 h-5 w-5 shrink-0"
              />
              <span className="min-w-0 flex-1 py-2">
                <span className={`block break-words text-base leading-6 ${done ? 'text-ink-400 line-through' : 'text-ink-100'}`}>{task.title}</span>
                {task.detail && <span className="block break-words text-sm leading-5 text-ink-400">{task.detail}</span>}
                <span className={`mt-0.5 block text-[13px] leading-5 ${task.status === 'needs_you' ? 'font-semibold text-warn' : 'text-ink-400'}`}>{TASK_WORDS[task.status]}</span>
              </span>
            </label>
            <IconButton icon={Trash2} label={`Remove ${task.title}`} tip="Remove" tone="stop" className="!h-11 !w-11 shrink-0" disabled={!live} onClick={() => void act({ do: 'task.remove', tic: tic.id, id: task.id })} />
          </li>
        );
      })}
    </ul>
  );
}
