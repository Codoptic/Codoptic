'use client';

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { matchesShortcut } from '@/lib/code-space/client/shortcuts';
import { CommandPaletteDialog } from './CommandPaletteDialog';
import { PaletteContext, type PaletteCommand, type PaletteRegistry, type PaletteSource } from './paletteContext';

export { usePaletteRegistry, type PaletteCommand, type PaletteSource } from './paletteContext';

const RECENT_KEY = 'codoptic.commandPalette.recent';
const RECENT_LIMIT = 8;

export function readRecentCommands(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string').slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

/**
 * Keyboard shortcut for the palette: Cmd+K on Mac, Ctrl+K elsewhere. It does not run where Monaco (the code editor)
 * or the terminal has focus: both use Ctrl/Cmd+K for their own chords (Monaco's key chords and the shell's
 * kill-to-end-of-line), so those keys go to them. The top-bar button still opens the palette from there.
 */
export function isPaletteShortcut(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean {
  return matchesShortcut('palette', event) && !event.shiftKey;
}

export function isInsideEditorOrTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.monaco-editor, .xterm') !== null;
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const sourcesRef = useRef(new Map<number, PaletteSource>());
  const nextKeyRef = useRef(0);
  const [isOpen, setIsOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const openRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const open = useCallback(() => {
    if (openRef.current) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openRef.current = true;
    setRecent(readRecentCommands());
    setIsOpen(true);
  }, []);

  const close = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setIsOpen(false);
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    // Focus goes back to where the person was, unless that element has gone.
    if (target && target.isConnected) target.focus();
  }, []);

  const register = useCallback((source: PaletteSource) => {
    const key = nextKeyRef.current++;
    sourcesRef.current.set(key, source);
    return () => {
      sourcesRef.current.delete(key);
    };
  }, []);

  const collect = useCallback(() => {
    const seen = new Set<string>();
    const commands: PaletteCommand[] = [];
    for (const source of sourcesRef.current.values()) {
      for (const command of source()) {
        if (seen.has(command.id)) continue;
        seen.add(command.id);
        commands.push(command);
      }
    }
    return commands;
  }, []);

  const recordUse = useCallback((id: string) => {
    setRecent((current) => {
      const next = [id, ...current.filter((item) => item !== id)].slice(0, RECENT_LIMIT);
      try {
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        // Recent actions are a convenience; a full or blocked store must not stop the action.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      if (isInsideEditorOrTerminal(event.target) || isInsideEditorOrTerminal(document.activeElement)) return;
      event.preventDefault();
      if (openRef.current) close();
      else open();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close, open]);

  const value = useMemo<PaletteRegistry>(
    () => ({ register, open, close, isOpen, collect, recordUse, recent }),
    [register, open, close, isOpen, collect, recordUse, recent],
  );

  return (
    <PaletteContext.Provider value={value}>
      {children}
      {isOpen && <CommandPaletteDialog onClose={close} />}
    </PaletteContext.Provider>
  );
}

/** Open the palette from a button. Outside a provider it does nothing. */
export function usePaletteOpener(): (() => void) | null {
  return useContext(PaletteContext)?.open ?? null;
}

/**
 * Register actions from the component that owns them. The source is read on every open, so it sees current state;
 * the registration is removed on unmount. Pass a function, not an array, so nothing is rebuilt on each render.
 */
export function useRegisterPaletteCommands(source: PaletteSource): void {
  const registry = useContext(PaletteContext);
  const sourceRef = useRef(source);
  const register = registry?.register;
  useEffect(() => {
    sourceRef.current = source;
  });
  useEffect(() => {
    if (!register) return;
    return register(() => sourceRef.current());
  }, [register]);
}
