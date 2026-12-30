/**
 * The keyboard shortcuts of Code Space, in one list. The key handlers ask this list whether a press is theirs
 * (matchesShortcut), and the shortcuts sheet draws its rows from the same list. A test fails when a handler is not on
 * the list, or a listed shortcut has no handler in the file it names.
 */

export type ShortcutId =
  | 'toggle-conversations' | 'toggle-changes' | 'save-file' | 'toggle-terminal' | 'toggle-tasks' | 'close-overlays'
  | 'stop-run' | 'background-command' | 'voice' | 'side-question' | 'palette' | 'shortcut-sheet'
  | 'send' | 'send-now' | 'back-to-last-message';

export interface ShortcutMatch {
  /** The character, as the key reports it (compared without case). */
  key?: string;
  /** The physical key, for keys whose character changes with the Option key on a Mac. */
  code?: string;
  /** Command or Control, whichever the person uses. */
  mod?: boolean;
  /** Exactly this set of modifiers, and no others. Command is never accepted when not listed. */
  ctrl?: boolean;
  alt?: boolean;
}

export interface Shortcut {
  id: ShortcutId;
  /** How the key is shown on the sheet. */
  keys: string;
  /** What it does, in plain words. */
  does: string;
  /** The press that triggers it. Absent for a shortcut that is only described, such as Enter in the composer. */
  match?: ShortcutMatch;
  /** The file whose key handler reads this entry. */
  handler?: string;
  /** Described on the sheet but handled by a widget's own keys (for example Enter in a box). */
  info?: boolean;
}

export const SHORTCUTS: ReadonlyArray<Shortcut> = [
  { id: 'toggle-conversations', keys: '⌘B', does: 'Show or hide conversations', match: { key: 'b', mod: true }, handler: 'components/code-space/CodeSpaceWorkspace.tsx' },
  { id: 'toggle-changes', keys: '⌘I', does: 'Show or hide changes, files and the terminal', match: { key: 'i', mod: true }, handler: 'components/code-space/CodeSpaceWorkspace.tsx' },
  { id: 'save-file', keys: '⌘S', does: 'Save the open file', match: { key: 's', mod: true }, handler: 'components/code-space/CodeSpaceWorkspace.tsx' },
  { id: 'side-question', keys: '⌘;', does: 'Ask about this run on the side', match: { key: ';', mod: true }, handler: 'components/code-space/SideQuestionPanel.tsx' },
  { id: 'palette', keys: '⌘K', does: 'Open the command palette', match: { key: 'k', mod: true }, handler: 'components/command-palette/CommandPaletteProvider.tsx' },
  { id: 'send', keys: '↵', does: 'Send', info: true },
  { id: 'send-now', keys: '⌘↵', does: 'Send now, without waiting for the current step', info: true },
  { id: 'voice', keys: '⌥V', does: 'Speak instead of typing', match: { code: 'KeyV', alt: true }, handler: 'components/code-space/AgentPanel.tsx' },
  { id: 'background-command', keys: 'Ctrl+B', does: 'Send the command this run is waiting on to the background', match: { key: 'b', ctrl: true }, handler: 'components/code-space/AgentPanel.tsx' },
  { id: 'toggle-terminal', keys: '⌘\\', does: 'Show the terminal', match: { key: '\\', mod: true }, handler: 'components/code-space/CodeSpaceWorkspace.tsx' },
  { id: 'toggle-tasks', keys: 'Ctrl+T', does: 'Show or hide the task list', match: { key: 't', ctrl: true }, handler: 'components/code-space/CodeSpaceWorkspace.tsx' },
  { id: 'close-overlays', keys: 'Esc', does: 'Close a dialog or drawer', match: { key: 'Escape' }, handler: 'components/code-space/CodeSpaceWorkspace.tsx' },
  { id: 'stop-run', keys: 'Esc', does: 'Stop the running agent', match: { key: 'Escape' }, handler: 'components/code-space/AgentPanel.tsx' },
  { id: 'back-to-last-message', keys: 'Esc Esc', does: 'Go back to your last message', info: true },
  { id: 'shortcut-sheet', keys: '?', does: 'Show this list (not while typing)', match: { key: '?' }, handler: 'components/code-space/useShortcutSheet.ts' },
];

export interface KeyPress { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }

/** Whether a key press is the one a shortcut is listed with. */
export function matchesShortcut(id: ShortcutId, press: KeyPress): boolean {
  const match = SHORTCUTS.find((item) => item.id === id)?.match;
  if (!match) return false;
  if (match.code !== undefined ? press.code !== match.code : match.key !== undefined && press.key.toLowerCase() !== match.key.toLowerCase()) return false;
  if (match.mod) return (press.metaKey || press.ctrlKey) && !press.altKey;
  return press.metaKey === false && press.ctrlKey === Boolean(match.ctrl) && press.altKey === Boolean(match.alt);
}
