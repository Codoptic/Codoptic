'use client';

/**
 * Form controls for the Properties panel. Each one shows Mixed for several elements that differ, applies a change at once,
 * and sends a merge key for one gesture (a drag or a run of arrow presses) so History keeps it as one step.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Token } from '@/lib/codesign/types';
import { colourHex, parseNumber, tokenNameOf, tokenRef, tokensFor, type FieldValue } from '@/lib/codesign/panels/properties';

export const CONTROL = 'min-h-11 w-full rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:min-h-9';
export const LABEL = 'text-xs text-ink-400';

export interface FieldProps {
  id: string;
  label: string;
  value: FieldValue;
  disabled?: boolean;
  /** Set a new CSS value; `merge` names the gesture, so one drag or one run of arrow presses is one History step. */
  onChange: (css: string, merge?: string) => void;
}

/** The token a value uses, if any, with the token's name shown in place of the raw value. */
export function TokenSwitch({ id, label, value, tokens, disabled, onChange }: FieldProps & { tokens: Token[] }) {
  const current = value.state === 'same' ? tokenNameOf(value.value) : null;
  const options = tokens;
  if (!options.length) return null;
  return (
    <select
      id={`${id}-token`}
      aria-label={`${label} token`}
      disabled={disabled || value.state === 'mixed'}
      value={current ?? ''}
      onChange={(e) => {
        const name = e.target.value;
        if (name === '') {
          // Detach: keep the value the token had, as a plain value.
          const t = options.find((o) => o.name === current);
          if (t) onChange(t.value);
        } else onChange(tokenRef(name));
      }}
      className="min-h-11 w-full rounded-md border border-ink-700 bg-ink-950 px-2 text-xs text-ink-200 focus-visible:outline-2 focus-visible:outline-accent md:min-h-9"
    >
      <option value="">Custom value</option>
      {options.map((t) => (
        <option key={t.name} value={t.name}>{t.label ?? t.name}</option>
      ))}
    </select>
  );
}

/** A length or number, typed, stepped with the arrow keys (ten with Shift) or scrubbed by dragging its label. */
export function NumberField({ id, label, value, disabled, onChange, scale = 1, unit = 'px', min, max, tokens = [], resolved }: FieldProps & { scale?: number; unit?: string; min?: number; max?: number; tokens?: Token[]; resolved?: string }) {
  // The number shown is the displayed value: a token shows what it stands for, and a percentage is scaled from its stored value.
  const shown = value.state === 'same' ? (resolved ?? value.value) : '';
  const parsed = parseNumber(shown);
  const current = parsed ? parsed.n * scale : 0;
  const [draft, setDraft] = useState<string | null>(null);
  const gesture = useRef<{ start: number; base: number; key: string } | null>(null);
  const floor = min ?? -Infinity;
  const ceil = max ?? Infinity;
  const within = (n: number) => Math.min(ceil, Math.max(floor, n));
  /** The stored CSS value for a displayed number. */
  const store = (n: number) => {
    const clamped = within(n);
    return scale === 1 ? `${round(clamped)}${parsed?.unit || unit}` : String(round(clamped / scale));
  };
  const commit = (text: string, merge?: string) => {
    const typed = parseNumber(text);
    if (!typed) return;
    onChange(scale === 1 ? `${round(within(typed.n))}${typed.unit || parsed?.unit || unit}` : String(round(within(typed.n) / scale)), merge);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const delta = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
      onChange(store(current + delta), `arrow:${id}`);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (draft !== null) commit(draft);
      setDraft(null);
    } else if (e.key === 'Escape') setDraft(null);
  };
  // A drag on the label scrubs the value: two pixels are one step, and a held Shift makes each step ten.
  const down = (e: ReactPointerEvent<HTMLLabelElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { start: e.clientX, base: current, key: `drag:${id}:${Math.random().toString(36).slice(2, 10)}` };
  };
  const move = (e: ReactPointerEvent<HTMLLabelElement>) => {
    const g = gesture.current;
    if (!g) return;
    const steps = Math.round((e.clientX - g.start) / 2) * (e.shiftKey ? 10 : 1);
    onChange(store(g.base + steps), g.key);
  };
  const up = () => {
    gesture.current = null;
  };
  const tokenHere = value.state === 'same' ? tokenNameOf(value.value) : null;
  // A value that is not one number, such as 12px 16px, is shown as written rather than as a guess.
  const text = value.state === 'mixed' ? '' : !shown ? '' : parsed ? `${round(current)}${scale === 1 ? parsed.unit || unit : ''}` : shown;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className={`${LABEL} cursor-ew-resize select-none`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          {label}
        </label>
        {tokenHere ? <span className="truncate text-xs text-accent" title={`Uses the token ${tokenHere}`}>{tokenHere}</span> : null}
      </div>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        disabled={disabled}
        placeholder={value.state === 'mixed' ? 'Mixed' : ''}
        value={draft ?? text}
        onFocus={() => setDraft(null)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null) commit(draft);
          setDraft(null);
        }}
        onKeyDown={onKey}
        className={CONTROL}
      />
      <TokenSwitch id={id} label={label} value={value} tokens={tokens} disabled={disabled} onChange={onChange} />
    </div>
  );
}

const round = (n: number) => Math.round(n * 100) / 100;

/** A colour: the design's colours first as swatches, then a picker and a field for any other value. */
export function ColourField({ id, label, value, tokens, disabled, onChange }: FieldProps & { tokens: Token[] }) {
  const palette = tokensFor(tokens, 'colour');
  const raw = value.state === 'same' ? value.value : '';
  const hex = colourHex(raw) ?? '#000000';
  const tokenHere = tokenNameOf(raw);
  return (
    <div className="space-y-2">
      <span id={`${id}-label`} className={LABEL}>{label}</span>
      {palette.length ? (
        <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-1">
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
      <TokenSwitch id={id} label={label} value={value} tokens={palette} disabled={disabled} onChange={onChange} />
      <div className="flex items-center gap-2">
        <input
          type="color"
          id={`${id}-picker`}
          aria-label={`${label}, pick a colour`}
          disabled={disabled || value.state === 'mixed'}
          value={hex}
          onChange={(e) => onChange(e.target.value)}
          className="h-11 w-11 shrink-0 cursor-pointer rounded-md border border-ink-700 bg-transparent p-0.5 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:h-9 md:w-9"
        />
        <input
          id={id}
          type="text"
          aria-label={`${label} value`}
          disabled={disabled}
          placeholder={value.state === 'mixed' ? 'Mixed' : ''}
          value={value.state === 'mixed' ? '' : tokenHere ? tokenHere : raw}
          onChange={(e) => onChange(e.target.value)}
          className={CONTROL}
        />
      </div>
    </div>
  );
}

/** A fixed set of values, shown as a select. */
export function ChoiceField({ id, label, value, options, disabled, onChange }: FieldProps & { options: Array<{ value: string; label: string }> }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className={LABEL}>{label}</label>
      <select
        id={id}
        disabled={disabled}
        value={value.state === 'same' ? value.value : ''}
        onChange={(e) => onChange(e.target.value)}
        className={CONTROL}
      >
        {value.state !== 'same' ? <option value="">{value.state === 'mixed' ? 'Mixed' : 'Not set'}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}

/** Free text, such as a font family or a picture's words. Commits on Enter or when it loses focus. A token shows what it stands for. */
export function TextField({ id, label, value, disabled, onChange, placeholder, tokens = [] }: FieldProps & { placeholder?: string; tokens?: Token[] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const token = value.state === 'same' ? tokenNameOf(value.value) : null;
  const shown = value.state === 'same' ? (token ? tokens.find((t) => t.name === token)?.value ?? value.value : value.value) : '';
  return (
    <div className="space-y-1">
      <label htmlFor={id} className={LABEL}>{label}</label>
      <TokenSwitch id={id} label={label} value={value} tokens={tokens} disabled={disabled} onChange={onChange} />
      <input
        id={id}
        type="text"
        disabled={disabled || Boolean(token)}
        placeholder={value.state === 'mixed' ? 'Mixed' : placeholder}
        value={draft ?? (value.state === 'mixed' ? '' : shown)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== shown) onChange(draft);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && draft !== null) {
            e.preventDefault();
            if (draft !== shown) onChange(draft);
            setDraft(null);
          } else if (e.key === 'Escape') setDraft(null);
        }}
        className={CONTROL}
      />
    </div>
  );
}

