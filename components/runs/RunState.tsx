'use client';

import { CircleAlert, CircleCheck, CircleStop, CircleX, Clock, Hourglass, Loader2, Moon, Pause } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { RunState as RunStateName } from './runsApi';

export type StateKey = RunStateName | 'ready' | 'look';

/**
 * One word, one icon and one colour per state. Failure is danger; a colour is never the only sign, so the word always shows.
 * Accent means working; warn means the person is needed; cool means passed.
 */
const STATES: Record<StateKey, { word: string; Icon: LucideIcon; className: string; spin?: boolean }> = {
  working: { word: 'Working', Icon: Loader2, className: 'text-accent', spin: true },
  waiting: { word: 'Needs you', Icon: CircleAlert, className: 'text-warn' },
  queued: { word: 'Queued', Icon: Clock, className: 'text-ink-400' },
  blocked: { word: 'Waiting for the model', Icon: Hourglass, className: 'text-warn' },
  done: { word: 'Done', Icon: CircleCheck, className: 'text-accent-cool' },
  look: { word: 'Check the result', Icon: CircleAlert, className: 'text-warn' },
  ready: { word: 'Ready to compare', Icon: CircleCheck, className: 'text-accent-cool' },
  failed: { word: 'Failed', Icon: CircleX, className: 'text-danger' },
  stopped: { word: 'Stopped', Icon: CircleStop, className: 'text-ink-400' },
  interrupted: { word: 'Interrupted', Icon: Pause, className: 'text-warn' },
  asleep: { word: 'Asleep', Icon: Moon, className: 'text-ink-300' },
};

export function StateLabel({ state }: { state: StateKey }) {
  const { word, Icon, className, spin } = STATES[state];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium ${className}`}>
      <Icon size={14} strokeWidth={2} aria-hidden className={spin ? 'animate-spin' : undefined} />
      {word}
    </span>
  );
}
