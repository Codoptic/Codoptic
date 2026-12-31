'use client';

import { Loader2, type LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, MouseEvent, Ref } from 'react';
import type { Side } from './floating';
import { Tooltip } from './Tooltip';

/**
 * What a control does, told by colour as well as by icon:
 * plain (looking, moving around), go (start, send, open), good (accept, keep, save), change (edit), warn (pause, retry), stop (stop, delete, reject).
 */
export type Tone = 'plain' | 'go' | 'good' | 'change' | 'warn' | 'stop';

const QUIET: Record<Tone, string> = {
  plain: 'text-ink-400 hover:bg-ink-800 hover:text-ink-100',
  go: 'text-accent hover:bg-accent/15',
  good: 'text-accent-cool hover:bg-accent-cool/15',
  change: 'text-accent-warm hover:bg-accent-warm/15',
  warn: 'text-warn hover:bg-warn/15',
  stop: 'text-danger hover:bg-danger/15',
};

const FILLED: Record<Tone, string> = {
  plain: 'border border-ink-600 bg-ink-850 text-ink-100 hover:bg-ink-800',
  go: 'bg-accent text-on-accent hover:brightness-110',
  good: 'bg-accent-cool text-on-accent hover:brightness-110',
  change: 'bg-accent-warm text-on-accent hover:brightness-110',
  warn: 'bg-warn text-on-accent hover:brightness-110',
  stop: 'bg-danger text-on-accent hover:brightness-110',
};

const BASE =
  'inline-flex shrink-0 items-center justify-center rounded-md font-medium transition-[background-color,filter,transform] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 aria-disabled:active:scale-100';

/**
 * A busy control stays focusable and says so, and ignores presses. A disabled button would drop the keyboard focus in the middle
 * of the action.
 */
function busyGuard(busy: boolean, onClick: ButtonHTMLAttributes<HTMLButtonElement>['onClick']) {
  return busy ? { 'aria-disabled': true, onClick: (event: MouseEvent<HTMLButtonElement>) => event.preventDefault() } : { onClick };
}

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'aria-label'> {
  icon: LucideIcon;
  /** The control's name: read aloud, and shown as the tooltip unless `tip` says more. A verb and what it acts on. */
  label: string;
  tip?: string;
  shortcut?: string;
  tone?: Tone;
  filled?: boolean;
  size?: 'sm' | 'md';
  busy?: boolean;
  /** For a control that stays on, such as a panel switch. */
  pressed?: boolean;
  side?: Side;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({ icon: Icon, label, tip, shortcut, tone = 'plain', filled = false, size = 'md', busy = false, pressed, side, className = '', disabled, type = 'button', ref, ...rest }: IconButtonProps) {
  const look = pressed ? 'bg-accent/15 text-accent' : filled ? FILLED[tone] : QUIET[tone];
  // A disabled control with a tip keeps keyboard focus, so the tip can say why it is off. Without a tip it is disabled as usual.
  const held = busy || (Boolean(disabled) && tip !== undefined);
  return (
    <Tooltip text={tip ?? label} shortcut={shortcut} side={side}>
      <button {...rest} {...(held ? busyGuard(true, rest.onClick) : { onClick: rest.onClick })} ref={ref} type={type} aria-label={label} aria-pressed={pressed} aria-busy={busy || undefined} disabled={held ? undefined : disabled} className={`ui-target ${BASE} ${size === 'sm' ? 'h-8 w-8' : 'h-9 w-9'} ${look} ${className}`}>
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Icon size={size === 'sm' ? 16 : 18} strokeWidth={1.9} aria-hidden />}
      </button>
    </Tooltip>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: LucideIcon;
  tone?: Tone;
  /** The page's one main action is filled; the others are not. */
  filled?: boolean;
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** For an action whose words matter: a decision, or the page's main action. Everything else is an IconButton. */
export function Button({ icon: Icon, tone = 'plain', filled = false, busy = false, className = '', disabled, type = 'button', children, ref, ...rest }: ButtonProps) {
  return (
    <button {...rest} {...busyGuard(busy, rest.onClick)} ref={ref} type={type} aria-busy={busy || undefined} disabled={disabled} className={`ui-target ${BASE} min-h-9 gap-2 px-3.5 text-sm ${filled ? FILLED[tone] : QUIET[tone]} ${className}`}>
      {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : Icon ? <Icon size={16} strokeWidth={1.9} aria-hidden /> : null}
      {children}
    </button>
  );
}
