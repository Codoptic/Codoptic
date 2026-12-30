'use client';

import { useEffect, useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';

/** A text box that keeps the words while typing and sends them once, when the person leaves the box or presses Enter. */
export function CommitText({ value, onCommit, label, multiline = false, ...rest }: { value: string; onCommit: (text: string) => void; label: string; multiline?: boolean } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = () => {
    if (text !== value) onCommit(text);
  };
  const common = {
    'aria-label': label,
    value: text,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: done,
  };
  const cls = 'w-full min-w-0 break-words rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
  if (multiline) {
    return (
      <textarea
        {...common}
        rows={3}
        className={`${cls} resize-y`}
        {...(rest as TextareaHTMLAttributes<HTMLTextAreaElement>)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            done();
          }
        }}
      />
    );
  }
  return (
    <input
      {...common}
      type="text"
      className={`${cls} min-h-11 md:min-h-9`}
      {...rest}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done();
        }
      }}
    />
  );
}
