/**
 * The items of the editor's header, in order. A list rather than markup, so a new command is one entry here: its label,
 * shortcut for the tooltip, icon, and what it does. `text` items are shown as plain words (the zoom readout).
 */
import type { LucideIcon } from 'lucide-react';

export interface HeaderItem {
  id: string;
  label: string;
  shortcut?: string;
  icon?: LucideIcon;
  /** Shown beside the icon, or instead of it when there is no icon. */
  text?: string;
  disabled?: boolean;
  /** Whether the button shows as pressed (for toggles such as the panel). */
  pressed?: boolean;
  run?: () => void;
  /** A plain readout with no action. */
  readout?: boolean;
  /** Left out on a phone, where the finer tools are not shown. */
  desktopOnly?: boolean;
  /** The words show at every width, not only on a large screen beside the icon. */
  alwaysText?: boolean;
}
