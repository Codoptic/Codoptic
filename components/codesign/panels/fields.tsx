'use client';

/**
 * Form controls for the Properties panel. A field shows the value the element has. When it has none of its own, it shows the
 * value the canvas draws, quietly, as a placeholder. A value set by hand has a dot and a reset. A number field also takes a
 * token name, so there is one box, not a box and a separate token menu. Each control sends one change, and a drag or a run of
 * arrow presses carries a merge key so History keeps it as one step.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Token } from '@/lib/codesign/types';
import { colourHex, parseNumber, tokenNameOf, tokenRef, tokensFor, type FieldValue } from '@/lib/codesign/panels/properties';

export const CONTROL = 'min-h-11 w-full rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100 placeholder:text-ink-500 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:min-h-9';
export const LABEL = 'text-xs text-ink-400';
const RESET = 'min-h-9 min-w-9 rounded-md px-1 text-xs text-ink-400 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:min-h-7';

export interface FieldProps {
  id: string;
  label: string;
  value: FieldValue;
  disabled?: boolean;
  /** The value the canvas draws when the element sets none of its own. Shown quietly. */
  drawn?: string;
  /** Set a new CSS value; `merge` names the gesture, so one drag or one run of arrow presses is one History step. An empty value clears it. */
  onChange: (css: string, merge?: string) => void;
}

/** A label, with a dot when the value is set by hand and a reset that clears it. */
type Scrub = {
  onPointerDown?: (e: ReactPointerEvent<HTMLLabelElement>) => void;
  onPointerMove?: (e: ReactPointerEvent<HTMLLabelElement>) => void;
  onPointerUp?: () => void;
};

function LabelRow({ id, label, set, disabled, onReset, scrub }: { id: string; label: string; set: boolean; disabled?: boolean; onReset: () => void; scrub?: Scrub }) {
  return (
    <div className="flex min-h-9 min-w-0 items-center justify-between gap-2 md:min-h-7">
      <label htmlFor={id} className={`${LABEL} min-w-0 truncate ${scrub ? 'cursor-ew-resize select-none' : ''}`} {...scrub} onPointerCancel={scrub?.onPointerUp}>
        {label}
        {set ? <span aria-hidden title="Set by hand" className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" /> : null}
      </label>
      {set ? <button type="button" disabled={disabled} onClick={onReset} aria-label={`Reset ${label}`} className={`${RESET} shrink-0`}>Reset</button> : null}
    </div>
  );
}

const round = (n: number) => Math.round(n * 100) / 100;

export interface NumberFieldProps extends FieldProps {
  scale?: number;
  unit?: string;
  min?: number;
  max?: number;
  tokens?: Token[];
  /** A letter shown inside the box, such as X or W, for a row of fields. */
  letter?: string;
}

/**
 * A length or a number: typed, stepped with the arrow keys (ten with Shift), or scrubbed by dragging its label. A token name
 * (or var(--name)) is also accepted and is stored as the token.
 */
export function NumberField({ id, label, value, disabled, onChange, drawn, scale = 1, unit = 'px', min, max, tokens = [], letter }: NumberFieldProps) {
  const set = value.state === 'same';
  const tokenHere = set ? tokenNameOf(value.value) : null;
  const shownValue = set ? (tokenHere ? tokenHere : value.value) : '';
  const parsed = set && !tokenHere ? parseNumber(value.value) : null;
  const current = parsed ? parsed.n * scale : 0;
  const [draft, setDraft] = useState<string | null>(null);
  const gesture = useRef<{ start: number; base: number; key: string } | null>(null);
  const floor = min ?? -Infinity;
  const ceil = max ?? Infinity;
  const within = (n: number) => Math.min(ceil, Math.max(floor, n));
  const store = (n: number) => {
    const clamped = within(n);
    return scale === 1 ? `${round(clamped)}${parsed?.unit || unit}` : String(round(clamped / scale));
  };
  const commit = (text: string, merge?: string) => {
    const t = text.trim();
    const name = tokens.some((x) => x.name === t) ? t : tokenNameOf(t);
    if (name && tokens.some((x) => x.name === name)) return onChange(tokenRef(name), merge);
    const typed = parseNumber(t);
    if (!typed) return;
    onChange(scale === 1 ? `${round(within(typed.n))}${typed.unit || parsed?.unit || unit}` : String(round(within(typed.n) / scale)), merge);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && parsed) {
      e.preventDefault();
      const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
      onChange(store(current + delta), `arrow:${id}`);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (draft !== null) commit(draft);
      setDraft(null);
    } else if (e.key === 'Escape') setDraft(null);
  };
  const down = (e: ReactPointerEvent<HTMLLabelElement>) => {
    if (disabled || !parsed) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { start: e.clientX, base: current, key: `drag:${id}:${Math.random().toString(36).slice(2, 10)}` };
  };
  const move = (e: ReactPointerEvent<HTMLLabelElement>) => {
    const g = gesture.current;
    if (!g) return;
    const steps = Math.round((e.clientX - g.start) / 2) * (e.shiftKey ? 10 : 1);
    onChange(store(g.base + steps), g.key);
  };
  const up = () => { gesture.current = null; };
  const text = value.state === 'mixed' ? '' : tokenHere ? tokenHere : parsed ? `${round(current)}${scale === 1 ? parsed.unit || unit : ''}` : shownValue;
  const listId = `${id}-tokens`;
  return (
    <div className="min-w-0 space-y-1">
      <LabelRow id={id} label={label} set={set} disabled={disabled} onReset={() => onChange('')} scrub={{ onPointerDown: down, onPointerMove: move, onPointerUp: up }} />
      <div className="relative">
        {letter ? <span aria-hidden className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs font-medium text-ink-400">{letter}</span> : null}
        <input
          id={id}
          type="text"
          inputMode="decimal"
          aria-label={letter ? label : undefined}
          list={tokens.length ? listId : undefined}
          disabled={disabled}
          placeholder={value.state === 'mixed' ? 'Mixed' : drawn ?? ''}
          value={draft ?? text}
          onFocus={() => setDraft(null)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft !== null) commit(draft);
            setDraft(null);
          }}
          onKeyDown={onKey}
          className={`${CONTROL} ${letter ? 'pl-7' : ''} ${tokenHere ? 'text-accent' : ''} ${set ? '' : 'text-ink-400'}`}
        />
      </div>
      {tokens.length ? (
        <datalist id={listId}>
          {tokens.map((t) => <option key={t.name} value={t.name}>{t.label ?? t.value}</option>)}
        </datalist>
      ) : null}
    </div>
  );
}

/** A colour: the design's colours first as swatches, then a field for a hex value or a token name, and a picker. */
export function ColourField({ id, label, value, tokens, disabled, onChange, drawn }: FieldProps & { tokens: Token[] }) {
  const palette = tokensFor(tokens, 'colour');
  const set = value.state === 'same';
  const raw = set ? value.value : '';
  // The picker shows the set colour, or else the colour the canvas draws, so it never shows black for a light heading.
  const hex = colourHex(set ? raw : drawn ?? '') ?? '#000000';
  const tokenHere = tokenNameOf(raw);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const t = text.trim();
    if (!t) return;
    const name = tokenNameOf(t) ?? (palette.some((p) => p.name === t) ? t : null);
    onChange(name ? tokenRef(name) : t);
  };
  return (
    <div className="min-w-0 space-y-2">
      <LabelRow id={`${id}`} label={label} set={set} disabled={disabled} onReset={() => onChange('')} />
      {palette.length ? (
        <div role="group" aria-label={`${label} colours from the design`} className="flex flex-wrap gap-1">
          {palette.map((t) => (
            <button
              key={t.name}
              type="button"
              disabled={disabled}
              aria-label={`Use ${t.label ?? t.name} (${t.value})`}
              aria-pressed={tokenHere === t.name}
              title={`${t.label ?? t.name} ${t.value}`}
              onClick={() => onChange(tokenRef(t.name))}
              className={`h-11 w-11 rounded-md border focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:h-9 md:w-9 ${tokenHere === t.name ? 'border-accent ring-2 ring-accent' : 'border-ink-700'}`}
              style={{ background: t.value }}
            />
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label}, pick a colour`}
          disabled={disabled || value.state === 'mixed'}
          value={hex}
          onChange={(e) => onChange(e.target.value)}
          className="h-11 w-11 shrink-0 cursor-pointer rounded-md border border-ink-700 bg-transparent p-0.5 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:h-9 md:w-9"
        />
        <input
          id={id}
          type="text"
          disabled={disabled}
          placeholder={value.state === 'mixed' ? 'Mixed' : drawn ?? 'Colour or token'}
          value={draft ?? (value.state === 'mixed' ? '' : tokenHere ?? raw)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { if (draft !== null) commit(draft); setDraft(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (draft !== null) commit(draft); setDraft(null); } else if (e.key === 'Escape') setDraft(null); }}
          className={`${CONTROL} ${tokenHere ? 'text-accent' : set ? '' : 'text-ink-400'}`}
        />
      </div>
    </div>
  );
}

/** A fixed set of values. Unset shows the value the canvas draws, quietly, or Default. */
export function ChoiceField({ id, label, value, options, disabled, onChange, drawn }: FieldProps & { options: Array<{ value: string; label: string }> }) {
  const set = value.state === 'same';
  return (
    <div className="min-w-0 space-y-1">
      <LabelRow id={id} label={label} set={set} disabled={disabled} onReset={() => onChange('')} />
      <select
        id={id}
        disabled={disabled}
        value={set ? value.value : ''}
        onChange={(e) => onChange(e.target.value)}
        className={`${CONTROL} ${set ? '' : 'text-ink-400'}`}
      >
        {!set ? <option value="">{value.state === 'mixed' ? 'Mixed' : drawn ?? 'Default'}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}

/** Free text, such as a font family or a picture's words. Commits on Enter or when it loses focus. A token name is stored as the token. */
export function TextField({ id, label, value, disabled, onChange, placeholder, tokens = [], drawn }: FieldProps & { placeholder?: string; tokens?: Token[] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = value.state === 'same';
  const token = set ? tokenNameOf(value.value) : null;
  const shown = set ? (token ?? value.value) : '';
  const commit = (text: string) => {
    const t = text.trim();
    const name = tokens.some((x) => x.name === t) ? t : tokenNameOf(t);
    onChange(name && tokens.some((x) => x.name === name) ? tokenRef(name) : text);
  };
  const listId = `${id}-tokens`;
  return (
    <div className="min-w-0 space-y-1">
      <LabelRow id={id} label={label} set={set} disabled={disabled} onReset={() => onChange('')} />
      <input
        id={id}
        type="text"
        list={tokens.length ? listId : undefined}
        disabled={disabled}
        placeholder={value.state === 'mixed' ? 'Mixed' : drawn ?? placeholder}
        value={draft ?? (value.state === 'mixed' ? '' : shown)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== shown) commit(draft);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && draft !== null) {
            e.preventDefault();
            if (draft !== shown) commit(draft);
            setDraft(null);
          } else if (e.key === 'Escape') setDraft(null);
        }}
        className={`${CONTROL} ${token ? 'text-accent' : set ? '' : 'text-ink-400'}`}
      />
      {tokens.length ? (
        <datalist id={listId}>
          {tokens.map((t) => <option key={t.name} value={t.name}>{t.label ?? t.value}</option>)}
        </datalist>
      ) : null}
    </div>
  );
}
