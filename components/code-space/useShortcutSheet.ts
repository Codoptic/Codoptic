'use client';

import { useCallback, useEffect, useState } from 'react';
import { matchesShortcut } from '@/lib/code-space/client/shortcuts';

interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: unknown;
}

/** Whether a key press is a plain question mark, outside any text box, so the sheet may open. */
export function isQuestionMarkPress(event: KeyPress): boolean {
  if (!matchesShortcut('shortcut-sheet', event)) return false;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!target) return true;
  const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable === true;
  return !typing;
}

/** Keeps the keyboard shortcuts sheet open or shut. A question mark opens it; Escape and the dialog's own close button shut it. */
export function useShortcutSheet(): { open: boolean; show: () => void; hide: () => void } {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => setOpen(false), []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isQuestionMarkPress(event)) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return { open, show, hide };
}
