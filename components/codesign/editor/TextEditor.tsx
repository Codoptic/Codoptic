'use client';

import { useEffect, useRef, useState } from 'react';

interface Props {
  text: string;
  /** Top-left of the element on the canvas, and its size, in screen pixels. */
  at: { x: number; y: number };
  size: { w: number; h: number };
  onCommit: (text: string) => void;
  onCancel: () => void;
}

/**
 * Edits an element's words in place. Enter saves, Shift+Enter starts a new line, Escape leaves the words as they were,
 * and leaving the field saves. The field is a plain text area, so it works with the keyboard and with screen readers.
 */
export function TextEditor({ text, at, size, onCommit, onCancel }: Props) {
  const [value, setValue] = useState(text);
  const field = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onCommit(value);
    else onCancel();
  };

  return (
    <textarea
      ref={field}
      aria-label="Words of the selected element"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      }}
      className="absolute z-10 resize-none rounded-sm border border-accent bg-ink-950 p-1 text-sm text-ink-100 outline-none"
      style={{ left: at.x, top: at.y, width: Math.max(80, size.w), minHeight: Math.max(24, size.h) }}
    />
  );
}
