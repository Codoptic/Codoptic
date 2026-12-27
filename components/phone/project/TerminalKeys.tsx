'use client';

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react';
import { useEffect, useRef, type MouseEvent, type PointerEvent, type ReactNode } from 'react';

/**
 * The keys a phone keyboard lacks, in a row above the keyboard. Pressing one keeps the keyboard open: the row never takes focus.
 * Arrows repeat while held.
 */
export interface KeysProps {
  ctrl: boolean;
  onCtrl: () => void;
  onKey: (data: string) => void;
  onArrow: (letter: 'A' | 'B' | 'C' | 'D') => void;
  onPaste: () => void;
  onCopy: () => void;
  onSelect: () => void;
  onCtrlC: () => void;
}

const KEY = 'min-h-11 min-w-11 shrink-0 rounded-lg border border-ink-600 bg-ink-850 px-3 font-mono text-[15px] text-ink-100 active:bg-ink-700 disabled:opacity-50';
const WORD = 'min-h-11 shrink-0 rounded-lg border border-ink-600 bg-ink-850 px-3 text-[15px] text-ink-100 active:bg-ink-700';

export function TerminalKeys(props: KeysProps) {
  const { ctrl, onCtrl, onKey, onArrow, onPaste, onCopy, onSelect, onCtrlC } = props;
  const repeat = useRef<{ wait?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> }>({});
  const stop = () => {
    clearTimeout(repeat.current.wait);
    clearInterval(repeat.current.every);
    repeat.current = {};
  };
  useEffect(() => stop, []);

  // Keeps the keyboard up: a press on the row does not move focus off the terminal.
  const keepFocus = (event: PointerEvent | MouseEvent) => event.preventDefault();

  const arrow = (letter: 'A' | 'B' | 'C' | 'D', icon: ReactNode, label: string) => (
    <button
      type="button"
      aria-label={label}
      className={KEY}
      onPointerDown={(event) => {
        keepFocus(event);
        stop();
        onArrow(letter);
        repeat.current.wait = setTimeout(() => {
          repeat.current.every = setInterval(() => onArrow(letter), 70);
        }, 380);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(event) => event.preventDefault()}
    >
      {icon}
    </button>
  );

  const plain = (label: string, data: string, aria?: string) => (
    <button type="button" className={KEY} aria-label={aria ?? label} onPointerDown={keepFocus} onClick={() => onKey(data)}>
      {label}
    </button>
  );

  return (
    <div role="toolbar" aria-label="Keys" onMouseDown={keepFocus} className="flex gap-1.5 overflow-x-auto border-t border-ink-700 bg-ink-900 px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {plain('Esc', '\u001b')}
      {plain('Tab', '\t')}
      <button type="button" aria-pressed={ctrl} aria-label="Ctrl, for the next key" className={`${KEY} ${ctrl ? '!border-accent !bg-accent/20 text-accent' : ''}`} onPointerDown={keepFocus} onClick={onCtrl}>
        Ctrl
      </button>
      {arrow('A', <ArrowUp size={18} aria-hidden />, 'Up arrow')}
      {arrow('B', <ArrowDown size={18} aria-hidden />, 'Down arrow')}
      {arrow('D', <ArrowLeft size={18} aria-hidden />, 'Left arrow')}
      {arrow('C', <ArrowRight size={18} aria-hidden />, 'Right arrow')}
      {plain('|', '|', 'Pipe')}
      {plain('~', '~', 'Tilde')}
      {plain('/', '/', 'Slash')}
      {plain('-', '-', 'Dash')}
      <button type="button" className={KEY} aria-label="Send Ctrl-C, to stop what is running" onPointerDown={keepFocus} onClick={onCtrlC}>
        ^C
      </button>
      <button type="button" className={WORD} onPointerDown={keepFocus} onClick={onPaste}>
        Paste
      </button>
      <button type="button" className={WORD} onPointerDown={keepFocus} onClick={onCopy}>
        Copy
      </button>
      <button type="button" className={WORD} onPointerDown={keepFocus} onClick={onSelect}>
        Select text
      </button>
    </div>
  );
}
