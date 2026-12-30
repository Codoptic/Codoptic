'use client';

/**
 * Find and replace across every board. The matches are listed; the ones chosen are changed in one step in History. A locked
 * element is listed but cannot be changed, so it is skipped and says so.
 */
import { useMemo, useState } from 'react';
import type { Design, DesignOp } from '@/lib/codesign/types';
import { findMatches, replaceOps, type FindKind, type Match } from '@/lib/codesign/panels/findReplace';
import { CONTROL, LABEL } from './fields';

export interface FindPanelProps {
  design: Design;
  select: (board: string, element: string | null) => void;
  apply: (ops: DesignOp[], label: string) => void;
}

const BUTTON = 'min-h-11 rounded-md border border-ink-700 px-3 text-sm text-ink-200 hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 md:min-h-9';
const LINK = 'min-h-11 max-w-full truncate rounded-md px-2 text-left text-sm text-accent hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent md:min-h-9';

export function FindPanel({ design, select, apply }: FindPanelProps) {
  const [kind, setKind] = useState<FindKind>('text');
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const matches: Match[] = useMemo(() => findMatches(design, { kind, query, replacement, matchCase }), [design, kind, query, replacement, matchCase]);
  // Everything unlocked is chosen until the person changes it; the list follows the search.
  const chosen = useMemo(() => new Set(picked ?? matches.filter((m) => !m.locked).map((m) => m.key)), [picked, matches]);
  const changeable = matches.filter((m) => !m.locked && chosen.has(m.key));
  const locked = matches.filter((m) => m.locked).length;

  const toggle = (key: string) => {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key); else next.add(key);
    setPicked(next);
  };

  const replace = () => {
    const plan = replaceOps(design, matches.filter((m) => chosen.has(m.key)));
    if (!plan.ops.length) return setMessage('Choose at least one match that can change.');
    apply(plan.ops, `Replaced “${query}” with “${replacement}” in ${plan.count} ${plan.count === 1 ? 'place' : 'places'}`);
    setPicked(null);
    setMessage(`Replaced in ${plan.count} ${plan.count === 1 ? 'place' : 'places'}.${plan.skipped ? ` Skipped ${plan.skipped} locked.` : ''}`);
  };

  const status = !query ? 'Type what to find.' : matches.length === 0 ? `No matches for “${query}”.` : `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}${locked ? `, ${locked} locked` : ''}`;

  return (
    <section aria-label="Find and replace" className="space-y-3 p-3 text-sm text-ink-100">
      <div className="grid gap-2">
        <label htmlFor="find-kind" className={LABEL}>Find in</label>
        <select id="find-kind" value={kind} onChange={(e) => { setKind(e.target.value as FindKind); setPicked(null); }} className={CONTROL}>
          <option value="text">Text</option>
          <option value="colour">Colour</option>
          <option value="font">Font</option>
        </select>
        <label htmlFor="find-query" className={LABEL}>Find</label>
        <input id="find-query" value={query} onChange={(e) => { setQuery(e.target.value); setPicked(null); }} className={CONTROL} />
        <label htmlFor="find-replacement" className={LABEL}>Replace with</label>
        <input id="find-replacement" value={replacement} onChange={(e) => setReplacement(e.target.value)} className={CONTROL} />
        <label className="flex min-h-11 items-center gap-2 text-sm md:min-h-9">
          <input type="checkbox" checked={matchCase} onChange={(e) => { setMatchCase(e.target.checked); setPicked(null); }} className="h-5 w-5" />
          Match case
        </label>
      </div>

      <div role="status" aria-live="polite" className="text-xs text-ink-400">{message ?? status}</div>

      {matches.length > 0 ? (
        <ul aria-label="Matches" className="space-y-1">
          {matches.map((m) => (
            <li key={m.key} className="flex items-start gap-2 rounded-md border border-ink-800 p-2">
              <input
                type="checkbox"
                checked={!m.locked && chosen.has(m.key)}
                disabled={m.locked}
                onChange={() => toggle(m.key)}
                aria-label={`Change ${m.label} on ${m.boardName}`}
                className="mt-1 h-5 w-5 shrink-0"
              />
              <div className="min-w-0 flex-1">
                {m.element !== undefined ? (
                  <button type="button" onClick={() => select(m.board, m.element!)} className={LINK}>{m.label}</button>
                ) : (
                  <span className="block px-2 py-1 text-ink-200">{m.label}</span>
                )}
                <p className="px-2 text-xs text-ink-400">{m.boardName}{m.prop ? ` · ${m.prop}` : m.token ? ' · token' : ''}</p>
                <p className="px-2 text-xs"><span className="text-ink-400 line-through">{m.before.slice(0, 60)}</span> <span className="text-ink-100">{m.after.slice(0, 60)}</span></p>
                {m.locked ? <p className="px-2 text-xs text-warn">Locked: unlock it to change it.</p> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      <button type="button" onClick={replace} disabled={!changeable.length} className={BUTTON}>
        Replace in {changeable.length} {changeable.length === 1 ? 'place' : 'places'}
      </button>
    </section>
  );
}
