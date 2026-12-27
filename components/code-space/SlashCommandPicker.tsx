'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { filterCommands } from '@/lib/code-space/client/slashPicker';
import type { SlashCommand } from '@/lib/code-space/client/commandRequests';

export interface SlashCommandPickerProps {
  commands: SlashCommand[];
  /** The text typed after the leading slash. */
  query: string;
  onPick: (name: string) => void;
  onDismiss: () => void;
  /** False further on in the text, where only names that start with the query are offered. */
  leading?: boolean;
}

/**
 * A listbox of the custom commands matching what the person has typed after `/`. The composer keeps the focus, so the
 * picker listens for its keys in the capture phase: ArrowUp/ArrowDown move, Enter or Tab picks, Escape dismisses. Enter
 * and Tab are only taken while there is a match, so an empty list never stops the message from being sent.
 */
export function SlashCommandPicker({ commands, query, onPick, onDismiss, leading = true }: SlashCommandPickerProps) {
  const matches = useMemo(() => filterCommands(commands, query, leading), [commands, query, leading]);
  const [highlight, setHighlight] = useState(0);

  useEffect(() => {
    setHighlight(0);
  }, [query]);

  const index = matches.length === 0 ? 0 : Math.min(highlight, matches.length - 1);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      // Keys belong to the picker only while the message box has focus: elsewhere the page keeps Enter, Tab and arrows.
      if (!document.activeElement?.closest('[data-agent-composer]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
        return;
      }
      if (matches.length === 0) return;
      if (event.key === 'ArrowDown') setHighlight((index + 1) % matches.length);
      else if (event.key === 'ArrowUp') setHighlight((index - 1 + matches.length) % matches.length);
      else if (event.key === 'Enter' || event.key === 'Tab') {
        const picked = matches[index];
        if (!picked) return;
        onPick(picked.name);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [matches, index, onDismiss, onPick]);

  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  return (
    <div ref={list} role="listbox" aria-label="Slash commands" className="mb-2 flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-xl border border-ink-700 bg-ink-850 p-1 font-sans text-[13px] leading-5 shadow-[0_-8px_24px_rgba(0,0,0,0.12)]">
      {matches.length === 0 && commands.length === 0 ? (
        <div className="px-2 py-1.5 text-ink-400">
          No custom commands for this project. Add prompt files in .codoptic/commands/ (commands from the repository load once you trust the workspace).
        </div>
      ) : null}
      {matches.length === 0 && commands.length > 0 ? <div className="px-2 py-1.5 text-ink-400">No matching commands</div> : null}
      {matches.map((command, position) => (
        <div
          key={`${command.origin}:${command.name}`}
          role="option"
          // The field keeps the keyboard: arrows and Enter pick from it, so the option itself is not a tab stop.
          tabIndex={-1}
          aria-selected={position === index}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setHighlight(position)}
          onClick={() => onPick(command.name)}
          className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 ${position === index ? 'bg-ink-800 text-ink-100' : 'text-ink-400'}`}
        >
          <span className="shrink-0 font-mono text-ink-200">/{command.name}</span>
          {command.argumentHint ? <span className="shrink-0 font-mono text-[13px] text-ink-400">{command.argumentHint}</span> : null}
          <span className="min-w-0 truncate">{command.description}</span>
        </div>
      ))}
    </div>
  );
}
