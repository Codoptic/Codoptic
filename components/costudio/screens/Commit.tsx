'use client';

import { useState, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';

/** A text box that keeps the words while typing and sends them once, when the person leaves the box or presses Enter. */
export function CommitText({ value, onCommit, label, multiline = false, bare = false, className = '', ...rest }: { value: string; onCommit: (text: string) => void; label: string; multiline?: boolean; bare?: boolean; className?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value);
  const [sent, setSent] = useState(value);
  if (value !== sent) {
    setSent(value);
    setText(value);
  }
  const done = () => {
    if (text !== value) onCommit(text);
  };
  const common = {
    'aria-label': label,
    value: text,
    onChange: (e: { target: { value: string } }) => setText(e.target.value),
    onBlur: done,
  };
  const field = 'w-full min-w-0 break-words rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
  const flat = 'w-full min-w-0 truncate rounded-md border border-transparent bg-transparent px-1 py-1 text-ink-100 hover:border-ink-700 focus:border-ink-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
  const cls = `${bare ? flat : field} ${className}`;
  if (multiline) {
    return (
      <textarea
        {...common}
        rows={3}
        {...(rest as TextareaHTMLAttributes<HTMLTextAreaElement>)}
        className={`${cls} resize-y`}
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
      {...rest}
      className={`${cls} min-h-11 md:min-h-9`}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          done();
        }
      }}
    />
  );
}
