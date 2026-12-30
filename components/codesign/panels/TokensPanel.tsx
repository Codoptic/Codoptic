'use client';

/**
 * The design's tokens in one list: colours, fonts, sizes, spacing, corners and shadows. Changing a value changes every board
 * that uses it. Renaming and removing keep every use in step, and removal asks what replaces a token that is in use.
 */
import { useMemo, useState } from 'react';
import type { Design, DesignOp, Token } from '@/lib/codesign/types';
import { colourHex } from '@/lib/codesign/panels/properties';
import { groupTokens, newToken, removeTokenOps, renameTokenOps, usageOf } from '@/lib/codesign/panels/tokens';
import { CONTROL } from './fields';

export interface TokensPanelProps {
  design: Design;
  /** Applies one change. `merge` joins a run of changes with the same key into one History step. */
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
}

const KIND_LABEL: Record<Token['kind'], string> = { colour: 'colour', font: 'font', size: 'size', space: 'spacing', radius: 'corner', shadow: 'shadow', other: 'token' };
const BUTTON = 'min-h-11 rounded-md border border-ink-700 px-3 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent md:min-h-9';

export function TokensPanel({ design, apply }: TokensPanelProps) {
  const groups = useMemo(() => groupTokens(design.tokens), [design.tokens]);
  const [kind, setKind] = useState<Token['kind']>('colour');
  return (
    <section aria-label="Tokens" className="space-y-4 p-3 text-sm text-ink-100">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <label htmlFor="token-kind" className="text-xs text-ink-400">New token</label>
          <select id="token-kind" value={kind} onChange={(e) => setKind(e.target.value as Token['kind'])} className={CONTROL}>
            {(Object.keys(KIND_LABEL) as Token['kind'][]).map((k) => (
              <option key={k} value={k}>{KIND_LABEL[k]}</option>
            ))}
          </select>
        </div>
        <button type="button" className={BUTTON} onClick={() => apply([{ op: 'token.put', token: newToken(design, kind) }], `Added a ${KIND_LABEL[kind]} token`)}>
          Add
        </button>
      </div>

      {groups.length === 0 ? <p className="text-ink-400">This design has no tokens yet. Add a colour, a font or a size above.</p> : null}

      {groups.map((g) => (
        <section key={g.kind} aria-label={g.label} className="space-y-2 border-t border-ink-800 pt-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{g.label}</h2>
          <ul className="space-y-3">
            {g.tokens.map((t) => (
              <TokenRow key={t.name} design={design} token={t} apply={apply} />
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

function TokenRow({ design, token, apply }: { design: Design; token: Token; apply: TokensPanelProps['apply'] }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  // The default keeps every place looking the same: the token's value takes its place.
  const [replacement, setReplacement] = useState('value:');
  const [error, setError] = useState<string | null>(null);
  const used = usageOf(design, token.name);
  const useText = used.elements === 0 ? 'Not used' : `Used in ${used.elements} ${used.elements === 1 ? 'place' : 'places'}`;
  const sameKind = design.tokens.filter((t) => t.kind === token.kind && t.name !== token.name);

  const saveName = () => {
    if (renaming === null) return;
    if (renaming.trim() === token.name || renaming.trim() === '') {
      // Nothing to rename: leave the name as it was, without a message.
      setRenaming(null);
      setError(null);
      return;
    }
    const outcome = renameTokenOps(design, token.name, renaming.trim());
    if (!outcome.ok) return setError(outcome.detail);
    setError(null);
    setRenaming(null);
    apply(outcome.ops, `Renamed ${token.name} to ${renaming.trim()}`);
  };
  const saveValue = (value: string, merge?: string) => {
    if (value.trim() === '' || value === token.value) return;
    apply([{ op: 'token.put', token: { ...token, value: value.trim() } }], `Changed ${token.name}`, merge);
  };
  const remove = () => {
    const outcome = removeTokenOps(design, token.name, replacement ? (replacement.startsWith('value:') ? { value: token.value } : replacement) : undefined);
    if (!outcome.ok) return setError(outcome.detail);
    setError(null);
    setRemoving(false);
    apply(outcome.ops, `Removed ${token.name}`);
  };
  const askOrRemove = () => {
    if (used.elements === 0 && used.tweaks === 0) return remove();
    setRemoving(true);
  };

  const keepsLook = replacement === '' || replacement.startsWith('value:');
  return (
    <li className="space-y-2 rounded-md border border-ink-800 p-2">
      <div className="flex items-center gap-2">
        {/* One swatch: it is the picker for a colour. */}
        {token.kind === 'colour' ? (
          <input
            type="color"
            aria-label={`Pick a colour for ${token.name}`}
            value={colourHex(token.value) ?? '#000000'}
            onChange={(e) => saveValue(e.target.value, `token:${token.name}`)}
            className="h-8 w-8 shrink-0 cursor-pointer rounded-md border border-ink-700 bg-transparent p-0.5 focus-visible:outline-2 focus-visible:outline-accent"
          />
        ) : null}
        <div className="min-w-0 flex-1">
          {renaming === null ? (
            <button type="button" onClick={() => setRenaming(token.name)} className="block max-w-full truncate rounded px-1 text-left text-ink-100 hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent" aria-label={`Rename ${token.name}`}>
              {token.label ?? token.name}
            </button>
          ) : (
            <input
              aria-label={`New name for ${token.name}`}
              autoFocus
              value={renaming}
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveName();
                else if (e.key === 'Escape') {
                  setRenaming(null);
                  setError(null);
                }
              }}
              onBlur={saveName}
              className="min-h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
            />
          )}
          <p className="px-1 text-xs text-ink-400">{useText}</p>
        </div>
        {/* The box has a fixed width; the field fills it (CONTROL is full width), so the name keeps the room left over. */}
        <div className="w-28 shrink-0">
          <input
            aria-label={`Value of ${token.name}`}
            defaultValue={token.value}
            key={token.value}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveValue((e.target as HTMLInputElement).value);
            }}
            onBlur={(e) => saveValue(e.target.value)}
            className={CONTROL}
          />
        </div>
        {removing ? null : (
          <button type="button" onClick={askOrRemove} className="shrink-0 rounded px-1 text-xs text-ink-400 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent">Remove</button>
        )}
      </div>
      {removing ? (
        <div className="space-y-2 rounded-md bg-ink-900 p-2">
          <p className="text-xs text-ink-300">
            {used.elements} {used.elements === 1 ? 'place' : 'places'} {keepsLook ? `keep ${token.value} and stop using ${token.name}` : `change to ${replacement.replace(/^var\(--|\)$/g, '')}`}. Undo brings it back.
          </p>
          <label htmlFor={`replace-${token.name}`} className="sr-only">What replaces {token.name} in its {used.elements} {used.elements === 1 ? 'place' : 'places'}?</label>
          <select id={`replace-${token.name}`} aria-label={`Replace ${token.name} with`} value={replacement} onChange={(e) => setReplacement(e.target.value)} className={CONTROL}>
            <option value="value:">Keep its value, {token.value}</option>
            {sameKind.map((t) => (
              <option key={t.name} value={t.name}>Use {t.label ?? t.name}</option>
            ))}
          </select>
          <div className="flex gap-2">
            <button type="button" disabled={!replacement} onClick={remove} className={`${BUTTON} disabled:opacity-50`}>{keepsLook ? `Remove from ${used.elements} ${used.elements === 1 ? 'place' : 'places'}` : 'Remove and replace'}</button>
            <button type="button" onClick={() => { setRemoving(false); setError(null); }} className={BUTTON}>Keep it</button>
          </div>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-warn">{error}</p> : null}
    </li>
  );
}
