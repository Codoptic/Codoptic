'use client';

import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { rankItems } from '@/lib/command-palette/fuzzy';
import { Dialog, field } from '@/components/ui';
import { usePaletteRegistry, type PaletteCommand } from './paletteContext';

/** Enough to scan; a query narrows the list further. Files can number in the thousands. */
const MAX_SHOWN = 60;

/**
 * The palette itself: one search box (a combobox) over a listbox of actions. Focus stays in the search box and
 * the highlighted row is announced through aria-activedescendant, so the arrow keys work for screen readers too.
 */
export function CommandPaletteDialog({ onClose }: { onClose: () => void }) {
  const registry = usePaletteRegistry();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const idBase = useId();
  const listId = `${idBase}-list`;
  const optionId = (index: number) => `${idBase}-option-${index}`;

  // Read once per open: this dialog mounts on open and unmounts on close.
  const commands = useMemo(() => registry.collect(), [registry]);
  const ranked = useMemo(() => {
    const matchable = commands.map((command) => ({ ...command, keywords: [...(command.keywords ?? []), command.group] }));
    return rankItems(matchable, query, registry.recent);
  }, [commands, query, registry.recent]);
  const shown: PaletteCommand[] = ranked.slice(0, MAX_SHOWN);
  const current = shown[Math.min(active, Math.max(shown.length - 1, 0))];

  useEffect(() => {
    if (!current) return;
    document.getElementById(optionId(shown.indexOf(current)))?.scrollIntoView?.({ block: 'nearest' });
    // optionId is derived from idBase, which is stable for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, current, shown.length]);

  const run = (command: PaletteCommand | undefined) => {
    if (!command || command.disabledReason) return;
    registry.recordUse(command.id);
    onClose();
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => (shown.length ? (index + 1) % shown.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => (shown.length ? (index - 1 + shown.length) % shown.length : 0));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(Math.max(shown.length - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(current);
    } else if (event.key === 'Tab') {
      // The search box is the only control: Tab stays in the dialog instead of leaving behind it.
      event.preventDefault();
    }
  };

  const statusText =
    ranked.length === 0 ? 'No actions match' : `${ranked.length} ${ranked.length === 1 ? 'action' : 'actions'} match`;

  return (
    <Dialog title="Search actions" bare width={640} onClose={onClose}>
      <div className="flex max-h-[70vh] flex-col">
        <div className="border-b border-ink-700 p-2">
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={current ? optionId(shown.indexOf(current)) : undefined}
            aria-label="Search actions"
            placeholder="Type an action, page, file or conversation"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            className={`${field} min-h-10 focus-visible:outline-offset-2`}
          />
        </div>
        <ul id={listId} role="listbox" aria-label="Actions" className="min-h-0 flex-1 overflow-y-auto p-1">
          {shown.map((command, index) => {
            const isActive = current === command;
            const disabled = Boolean(command.disabledReason);
            return (
              <li
                key={command.id}
                id={optionId(index)}
                role="option"
                tabIndex={-1}
                aria-selected={isActive}
                aria-disabled={disabled || undefined}
                onMouseMove={() => setActive(index)}
                onClick={() => run(command)}
                className={`ui-row flex cursor-default items-center justify-between gap-3 rounded-md px-3 py-2 text-[13px] ${isActive ? 'bg-accent/15 text-ink-100' : 'text-ink-200'} ${disabled ? 'opacity-60' : ''}`}
              >
                <span className="min-w-0">
                  <span className="block truncate">{command.title}</span>
                  {command.detail && !disabled && <span className="block truncate text-[13px] text-ink-400">{command.detail}</span>}
                  {disabled && <span className="block text-[13px] text-ink-400">{command.disabledReason}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-[13px] text-ink-400">
                  <span>{command.group}</span>
                  {command.shortcut && <kbd className="rounded border border-ink-600 px-1.5 py-0.5 font-mono text-[13px] leading-4">{command.shortcut}</kbd>}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center justify-between gap-3 border-t border-ink-700 px-3 py-2 text-[13px] text-ink-400">
          <span role="status" aria-live="polite">
            {statusText}
            {ranked.length > shown.length ? `, showing the first ${shown.length}` : ''}
          </span>
          <span aria-hidden="true">↑↓ move · Enter runs · Esc closes</span>
        </div>
      </div>
    </Dialog>
  );
}
