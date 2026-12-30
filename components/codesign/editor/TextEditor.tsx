'use client';

import { useEffect, useRef, useState } from 'react';
import { plainWords, textEditKey } from './textKeys';

interface Props {
  text: string;
  /** Top-left of the element on the canvas, and its size, in screen pixels. */
  at: { x: number; y: number };
  size: { w: number; h: number };
  onCommit: (text: string) => void;
  onCancel: () => void;
  /** Where the caret goes: the character under the double-click. Unset puts it at the end. */
  caret?: number;
}

/**
 * Edits an element's words in place. Enter saves, Shift+Enter starts a new line, Escape leaves the words as they were,
 * and leaving the field saves. The field is a plain text area, so it works with the keyboard and with screen readers.
 */
export function TextEditor({ text, at, size, onCommit, onCancel, caret }: Props) {
  const [value, setValue] = useState(text);
  const field = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    const at = Math.min(caret ?? text.length, text.length);
    el.setSelectionRange(at, at);
  }, [caret, text.length]);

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
      onPaste={(e) => {
        // A paste keeps the words only: the styling and hidden characters of the source are dropped.
        e.preventDefault();
        const el = e.currentTarget;
        const words = plainWords(e.clipboardData.getData('text/plain'));
        const next = el.value.slice(0, el.selectionStart) + words + el.value.slice(el.selectionEnd);
        setValue(next);
        const at = el.selectionStart + words.length;
        requestAnimationFrame(() => el.setSelectionRange(at, at));
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        const action = textEditKey(e.key, e.shiftKey);
        if (action === 'save') {
          e.preventDefault();
          finish(true);
        }
      }}
      className="absolute z-10 resize-none rounded-sm border border-accent bg-ink-950 p-1 text-sm text-ink-100 outline-none"
      style={{ left: at.x, top: at.y, width: Math.max(80, size.w), minHeight: Math.max(24, size.h) }}
    />
  );
}
