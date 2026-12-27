'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A name edited in place. Enter or leaving the field keeps it; Escape gives back null, which means no change.
 * The guard makes sure one edit reports once, even when Enter is followed by the field losing focus.
 */
export function RenameField({ value, label, onDone, className = '' }: { value: string; label: string; onDone: (title: string | null) => void; className?: string }) {
  const [text, setText] = useState(value);
  const field = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (title: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(title);
  };
  return (
    <input
      ref={field}
      aria-label={label}
      value={text}
      maxLength={120}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(text);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(text)}
      className={`ui-row h-8 min-w-0 flex-1 rounded-md border border-accent bg-ink-950 px-2 text-[13px] text-ink-100 outline-none ${className}`}
    />
  );
}
