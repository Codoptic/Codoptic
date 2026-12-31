'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * Hands focus back to the control that opened a dialog when the dialog closes. The opener is noted by `remember`, which the
 * open handler calls before it opens the dialog: by the time the dialog is on screen, focus has already moved into it.
 */
export function useFocusReturn(open: boolean): () => void {
  const opener = useRef<HTMLElement | null>(null);
  const shown = useRef(false);
  const remember = useCallback(() => {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }, []);
  useEffect(() => {
    if (shown.current && !open) opener.current?.focus();
    shown.current = open;
  }, [open]);
  return remember;
}
