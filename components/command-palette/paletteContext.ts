'use client';

import { createContext, useContext } from 'react';

/** The palette's types and context, apart from the provider so the dialog can read them without importing it. */

/** One action the palette can run. Actions are registered by the component that owns them. */
export interface PaletteCommand {
  /** Stable across renders, unique among the actions shown at once. */
  id: string;
  title: string;
  /** Section shown beside the title, for example "Navigate" or "Code Space". */
  group: string;
  keywords?: readonly string[];
  /** Shown beside the title as a hint, for example the key that does the same thing. */
  shortcut?: string;
  /** A line under the title that tells similar actions apart, for example "2 boards · edited today". */
  detail?: string;
  /** When set the action is listed but cannot run now; the reason is shown and says why. */
  disabledReason?: string;
  run: () => void;
}

/** A source is read when the palette opens, so its actions always reflect the page as it is then. */
export type PaletteSource = () => PaletteCommand[];

export interface PaletteRegistry {
  register: (source: PaletteSource) => () => void;
  open: () => void;
  close: () => void;
  isOpen: boolean;
  collect: () => PaletteCommand[];
  recordUse: (id: string) => void;
  recent: string[];
}

export const PaletteContext = createContext<PaletteRegistry | null>(null);
/** Read-only access for the palette dialog and the top-bar button. */
export function usePaletteRegistry(): PaletteRegistry {
  const registry = useContext(PaletteContext);
  if (!registry) throw new Error('usePaletteRegistry must be used inside CommandPaletteProvider');
  return registry;
}
