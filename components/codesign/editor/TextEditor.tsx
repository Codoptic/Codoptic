'use client';

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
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
  /** The look of the words on the board: family, size, colour and background. Only the outline is the editor's. */
  look?: CSSProperties;
  /** Selects every word when the editor opens, so typing replaces them (a new text element's stand-in). */
  selectAll?: boolean;
}

/**
 * Edits an element's words in place. Enter saves, Shift+Enter starts a new line, Escape leaves the words as they were,
 * and leaving the field saves. The field is a plain text area, so it works with the keyboard and with screen readers.
 */
export function TextEditor({ text, at, size, onCommit, onCancel, caret, look, selectAll }: Props) {
  const [value, setValue] = useState(text);
  const field = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  // The field is exactly as tall as its words, so it covers nothing below them, and it grows and shrinks as the words change.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    if (selectAll) {
      el.setSelectionRange(0, text.length);
      return;
    }
    const at = Math.min(caret ?? text.length, text.length);
    el.setSelectionRange(at, at);
  }, [caret, selectAll, text.length]);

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
      rows={1}
      className="absolute z-10 resize-none overflow-hidden border-0 outline outline-2 -outline-offset-2 outline-accent"
      style={{ ...look, left: at.x, top: at.y, width: Math.max(80, size.w) }}
    />
  );
}
