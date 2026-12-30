'use client';

import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { ArrowUp, Paperclip, Square } from 'lucide-react';
import { IconButton } from '@/components/ui/Button';

/** The box grows with the words up to this height, then scrolls. */
const MAX_HEIGHT = 160;

/**
 * The design chat's message box, drawn like the Code agent's composer: a rounded box that grows with the text, an attach icon,
 * a round send button in the accent colour, and Stop while the agent works. Enter sends; Shift+Enter starts a new line.
 */
export function Composer({
  value,
  busy,
  attached,
  onChange,
  onSubmit,
  onStop,
  onAttach,
  attachDisabled = false,
}: {
  value: string;
  busy: boolean;
  attached: number;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  onAttach: (files: FileList | null) => void;
  attachDisabled?: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The box is one line high when empty and grows with what is typed, so nothing is cut off.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!busy && value.trim()) onSubmit();
    }
  };

  return (
    <form
      className="rounded-2xl border border-ink-600 bg-ink-900 px-3 pb-1.5 pt-2.5 shadow-[0_6px_24px_rgba(0,0,0,0.12)] focus-within:border-accent"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && value.trim()) onSubmit();
      }}
    >
      <label className="sr-only" htmlFor="codesign-chat-input">Ask the design agent</label>
      <textarea
        id="codesign-chat-input"
        ref={box}
        rows={1}
        maxLength={4000}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKey}
        placeholder="Describe a change, or a new board"
        className="block max-h-40 w-full resize-none bg-transparent text-sm leading-6 text-ink-100 placeholder:text-ink-500 focus:outline-none"
      />
      <div className="mt-1.5 flex items-center gap-1">
        <IconButton icon={Paperclip} label="Attach a file" tip={attached > 0 ? `${attached} attached` : 'Attach a file'} size="sm" disabled={busy || attachDisabled} onClick={() => picker.current?.click()} />
        <input
          ref={picker}
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          accept="image/png,image/jpeg,image/webp,image/gif,.md,.txt,.css,.json,.csv,.html"
          disabled={busy || attachDisabled}
          onChange={(e) => {
            onAttach(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="ml-auto flex items-center gap-1">
          {busy ? (
            <IconButton icon={Square} label="Stop" tone="stop" filled onClick={onStop} />
          ) : (
            <IconButton icon={ArrowUp} label="Send" shortcut="↵" tone="go" filled type="submit" className="rounded-full" disabled={!value.trim()} />
          )}
        </span>
      </div>
    </form>
  );
}
