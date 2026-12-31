import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { BoxReport } from '@/lib/codesign/preview';
import type { Design, DesignOp } from '@/lib/codesign/types';

/** What every side panel gets. The editor owns the state; a panel asks for changes through `apply` and never edits the design itself. */
export interface PanelProps {
  design: Design;
  /** The board the person has open or selected first, if any. */
  board: string | null;
  /** The elements selected on that board. */
  selected: string[];
  /** Measured boxes per board, from the frames. */
  measured: Record<string, Record<string, BoxReport>>;
  /** Select a board, and optionally one element on it. */
  select: (board: string, element: string | null) => void;
  /** Select several elements on one board, in the order given. An empty list clears the element selection. */
  selectElements?: (board: string, elements: string[]) => void;
  /** Make one step in History from these operations. `merge` joins a run of changes with the same key (one drag) into one step. */
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
  /** Put words in the chat's message box (not sent). */
  draft: (text: string) => void;
  /** The last words offered to the chat (see `draft`), with the nonce that makes a repeat land. */
  draftText?: { text: string; nonce: number; send?: boolean };
}

export interface PanelDef {
  id: string;
  label: string;
  icon: LucideIcon;
  component: ComponentType<PanelProps>;
  /** Shown as a tab in the panel's row. The others sit behind the More menu, with their names. */
  primary?: boolean;
  /** On a phone (under 768 px) it opens as a bottom sheet over the canvas, so the selected thing stays in view. */
  sheet?: boolean;
}
