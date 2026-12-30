'use client';

import { useState, type KeyboardEvent } from 'react';
import { Dialog } from '@/components/ui';
import { filterIcons, iconShapes } from './icons';

/** A searchable grid of the icon set. Enter in the search box takes the first icon that matches. */
export function IconPicker({ onPick, onClose }: { onPick: (name: string) => void; onClose: () => void }) {
  const [words, setWords] = useState('');
  const names = filterIcons(words);
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && names[0]) {
      e.preventDefault();
      onPick(names[0]);
    }
  };
  return (
    <Dialog title="Insert an icon" description="The icon takes the accent colour of the design." onClose={onClose} width={520}>
      <input
        type="search"
        aria-label="Search icons"
        placeholder="Search icons"
        autoFocus
        value={words}
        onChange={(e) => setWords(e.target.value)}
        onKeyDown={onKey}
        className="mb-3 w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100 placeholder:text-ink-500"
      />
      {names.length === 0 ? <p className="text-sm text-ink-400">No icon matches those words.</p> : null}
      <ul className="grid max-h-80 grid-cols-5 gap-2 overflow-y-auto">
        {names.map((name) => (
          <li key={name}>
            <button type="button" aria-label={name} title={name} onClick={() => onPick(name)} className="flex w-full flex-col items-center gap-1 rounded-md p-2 text-accent hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
                {iconShapes(name).map((s, i) =>
                  s.t === 'path' ? <path key={i} d={s.d} /> : s.t === 'circle' ? <circle key={i} cx={s.cx} cy={s.cy} r={s.r} /> : <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.rx ?? 0} />,
                )}
              </svg>
              <span className="w-full truncate text-center text-[11px] text-ink-400">{name}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
