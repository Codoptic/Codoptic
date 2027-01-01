'use client';

import { useEffect, useRef } from 'react';

/** A text the check listed: its key (for Keep it), its board and the first 60 characters of it. */
export interface ListedLine {
  key: string;
  boardId: string;
  boardName: string;
  text: string;
  /** False for a word no visitor can read: it is listed, with no Keep it. */
  keepable?: boolean;
}

/** What the check left out of one link's copy. Nothing is shown for an empty list. */
export interface LeftOutState {
  /** Taken out because no one can see them. Each has a Keep it. */
  removed: ListedLine[];
  /** Kept because a board could not be tried in every combination of states. Listed, not removed. */
  notChecked: ListedLine[];
  /** Words of fields and menus that are not on show. Kept, and listed. */
  notOnShow: ListedLine[];
}

export const NO_LEFT_OUT: LeftOutState = { removed: [], notChecked: [], notOnShow: [] };

/**
 * The texts a link's copy left out. Each removed text has its own Keep it. After a Keep it the focus goes to the next line (or the
 * previous one), so a keyboard or a screen reader stays where it was. The two other lists are quiet and open when pressed.
 */
export function LeftOutLists({ lists, busy, onKeep }: { lists: LeftOutState; busy: boolean; onKeep: (key: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const focusNext = useRef<string | null>(null);

  // Runs when the check is read again: the kept line has gone, so focus the line that took its place.
  useEffect(() => {
    const next = focusNext.current;
    if (next === null) return;
    focusNext.current = null;
    (buttons.current.get(next) ?? wrap.current)?.focus();
  }, [lists]);

  const { removed, notChecked, notOnShow } = lists;
  return (
    <div ref={wrap} tabIndex={-1} className="grid gap-2 outline-none">
      {removed.length > 0 && (
        <section className="grid gap-2 rounded-lg border border-ink-700 p-3 text-sm">
          <h4 className="font-medium text-ink-200">Left out of the copy</h4>
          <p className="text-ink-400">These words cannot be seen on the board, so they are not in the copy. Keep one if it should be.</p>
          <ul className="grid gap-2">
            {removed.map((line, i) => (
              <li key={line.key} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words text-ink-300">{line.boardName || 'Untitled board'}: “{line.text}”</span>
                {line.keepable !== false && (
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) buttons.current.set(line.key, el);
                      else buttons.current.delete(line.key);
                    }}
                    disabled={busy}
                    aria-label={`Keep it: ${line.text}`}
                    onClick={() => {
                      focusNext.current = (removed[i + 1] ?? removed[i - 1])?.key ?? null;
                      onKeep(line.key);
                    }}
                    className="min-h-11 rounded-lg px-3 text-ink-100 hover:bg-ink-800 disabled:opacity-50"
                  >
                    Keep it
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {notChecked.length > 0 && (
        <details className="rounded-lg border border-ink-700 p-3 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 text-ink-300">Could not be checked ({notChecked.length})</summary>
          <p className="py-1 text-ink-400">Codoptic could not try every way this board can show. These words stay in the copy.</p>
          <ul className="grid list-disc gap-1 pl-5 text-ink-300">
            {notChecked.map((line) => <li key={line.key} className="break-words">{line.boardName || 'Untitled board'}: “{line.text}”</li>)}
          </ul>
        </details>
      )}
      {notOnShow.length > 0 && (
        <details className="rounded-lg border border-ink-700 p-3 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 text-ink-300">Not on show ({notOnShow.length})</summary>
          <p className="py-1 text-ink-400">These words are in a field or a menu and are not on show. They stay in the copy.</p>
          <ul className="grid list-disc gap-1 pl-5 text-ink-300">
            {notOnShow.map((line) => <li key={line.key} className="break-words">{line.boardName || 'Untitled board'}: “{line.text}”</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}
