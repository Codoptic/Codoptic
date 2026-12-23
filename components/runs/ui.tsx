'use client';

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { RunState } from './runsApi';

const base = 'inline-flex min-h-9 items-center justify-center rounded-md border px-3 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rl-accent)] disabled:cursor-not-allowed disabled:opacity-50';

export function Button({ primary, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      className={`${base} ${primary ? 'border-[var(--rl-accent)] bg-[var(--rl-accent)] font-medium text-[var(--rl-on-accent)]' : 'border-[var(--rl-rule)] text-[var(--rl-text)] hover:border-[var(--rl-accent)]'} ${className}`}
    />
  );
}

export const field = 'min-h-9 w-full rounded-md border border-[var(--rl-rule)] bg-[var(--rl-ground)] px-3 text-[13px] text-[var(--rl-text)] placeholder:text-[var(--rl-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--rl-accent)]';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[13px] text-[var(--rl-muted)]">
      {label}
      {children}
    </label>
  );
}

/** Each state says itself in words; the colour only helps the eye find it. */
const STATES: Record<RunState | 'ready', { words: string; colour: string }> = {
  working: { words: 'Working', colour: 'var(--rl-accent)' },
  waiting: { words: 'Waiting for you', colour: 'var(--rl-edit)' },
  queued: { words: 'Queued', colour: 'var(--rl-muted)' },
  blocked: { words: 'Waiting for the model', colour: 'var(--rl-edit)' },
  done: { words: 'Done', colour: 'var(--rl-test)' },
  ready: { words: 'Ready to compare', colour: 'var(--rl-test)' },
  failed: { words: 'Failed', colour: 'var(--rl-edit)' },
  stopped: { words: 'Stopped', colour: 'var(--rl-muted)' },
  interrupted: { words: 'Interrupted', colour: 'var(--rl-edit)' },
};

export function State({ state }: { state: keyof typeof STATES }) {
  const { words, colour } = STATES[state];
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-[13px]" style={{ color: colour }}>
      <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: colour }} />
      {words}
    </span>
  );
}

export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const count = (n: number): string => (n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k` : `${(n / 1_000_000).toFixed(1)}M`);
