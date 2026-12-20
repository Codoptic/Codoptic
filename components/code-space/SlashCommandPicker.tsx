'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { filterCommands } from '@/lib/code-space/client/slashPicker';
import type { SlashCommand } from '@/lib/code-space/client/commandRequests';

export interface SlashCommandPickerProps {
  commands: SlashCommand[];
  /** The text typed after the leading slash. */
  query: string;
  onPick: (name: string) => void;
  onDismiss: () => void;
}

/**
 * A listbox of the custom commands matching what the person has typed after `/`. The composer keeps the focus, so the
 * picker listens for its keys in the capture phase: ArrowUp/ArrowDown move, Enter or Tab picks, Escape dismisses. Enter
 * and Tab are only taken while there is a match, so an empty list never stops the message from being sent.
 */
export function SlashCommandPicker({ commands, query, onPick, onDismiss }: SlashCommandPickerProps) {
  const matches = useMemo(() => filterCommands(commands, query), [commands, query]);
  const [highlight, setHighlight] = useState(0);

  useEffect(() => {
    setHighlight(0);
  }, [query]);

  const index = matches.length === 0 ? 0 : Math.min(highlight, matches.length - 1);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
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

  return (
    <div role="listbox" aria-label="Slash commands" className="mb-2 flex max-h-64 flex-col gap-0.5 overflow-y-auto rounded-xl border border-[#30363d] bg-[#161b22] p-1 font-sans text-[12px] leading-5 shadow-[0_-8px_24px_rgba(0,0,0,0.12)]">
      {matches.length === 0 && commands.length === 0 ? (
        <div className="px-2 py-1.5 text-[#8e8e93]">
          No custom commands for this project. Add prompt files in .codoptic/commands/ (commands from the repository load once you trust the workspace).
        </div>
      ) : null}
      {matches.length === 0 && commands.length > 0 ? <div className="px-2 py-1.5 text-[#8e8e93]">No matching commands</div> : null}
      {matches.map((command, position) => (
        <div
          key={`${command.origin}:${command.name}`}
          role="option"
          aria-selected={position === index}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setHighlight(position)}
          onClick={() => onPick(command.name)}
          className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 ${position === index ? 'bg-[#21262d] text-[#e6edf3]' : 'text-[#8e8e93]'}`}
        >
          <span className="shrink-0 font-mono text-[#d6d6d6]">/{command.name}</span>
          {command.argumentHint ? <span className="shrink-0 font-mono text-[11px] text-[#6e7681]">{command.argumentHint}</span> : null}
          <span className="min-w-0 truncate">{command.description}</span>
        </div>
      ))}
    </div>
  );
}
