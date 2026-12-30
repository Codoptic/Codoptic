import type { PaletteCommand } from '@/components/command-palette/CommandPaletteProvider';
import type { Mode } from '@/lib/state/store';
import { MODES } from './ModeToggle';

export interface EditorPaletteActions {
  isEditorVisible: boolean;
  isInspectorVisible: boolean;
  onToggleEditor: () => void;
  onToggleInspector: () => void;
  onFitView: () => void;
  onResetLayout: () => void;
  onExportPng: () => void;
  onExportSvg: () => void;
  onCopyPng: () => void;
}

/**
 * Shell-level actions: the pages in the side rail, the theme switch, and, on the diagram page, the diagram actions
 * that the top bar shows. Only actions that can run on this page are listed; the rest are left out.
 */
export function shellPaletteCommands(input: {
  mode: Mode;
  theme: 'light' | 'dark';
  go: (mode: Mode) => void;
  toggleTheme: () => void;
  editor: EditorPaletteActions | null;
  /** Opens the research list on the runs page. Left out when the page cannot open it. */
  openResearch?: () => void;
}): PaletteCommand[] {
  const commands: PaletteCommand[] = MODES.map((entry) => ({
    id: `page:${entry.id}`,
    title: `Go to ${entry.label}`,
    group: 'Pages',
    keywords: [entry.label, entry.hint],
    disabledReason: input.mode === entry.id ? 'You are on this page' : undefined,
    run: () => input.go(entry.id),
  }));
  const next = input.theme === 'light' ? 'dark' : 'light';
  commands.push({
    id: 'theme:toggle',
    title: `Switch to the ${next} theme`,
    group: 'Appearance',
    keywords: ['theme', 'colour', 'color', 'light', 'dark', 'mode'],
    run: input.toggleTheme,
  });
  if (input.openResearch) {
    const openResearch = input.openResearch;
    commands.push({ id: 'research:open', title: 'Start or find research', group: 'Research', keywords: ['research', 'report', 'study', 'investigate', 'sources', 'runs'], run: openResearch });
  }
  const editor = input.editor;
  if (input.mode === 'editor' && editor) commands.push(...diagramPaletteCommands(editor));
  return commands;
}

/** The diagram page's actions. The diagram workspace registers these itself, since it owns the panels and the canvas. */
export function diagramPaletteCommands(editor: EditorPaletteActions): PaletteCommand[] {
  return [
    { id: 'diagram:toggle-editor', title: editor.isEditorVisible ? 'Hide the code editor' : 'Show the code editor', group: 'Diagram', keywords: ['dsl', 'text', 'panel'], run: editor.onToggleEditor },
    { id: 'diagram:toggle-inspector', title: editor.isInspectorVisible ? 'Hide the inspector' : 'Show the inspector', group: 'Diagram', keywords: ['node', 'properties', 'panel'], run: editor.onToggleInspector },
    { id: 'diagram:fit-view', title: 'Fit the diagram to the window', group: 'Diagram', keywords: ['zoom', 'view', 'center'], run: editor.onFitView },
    { id: 'diagram:reset-layout', title: 'Reset the diagram layout', group: 'Diagram', keywords: ['layout', 'positions', 'reset', 'auto'], run: editor.onResetLayout },
    { id: 'diagram:export-png', title: 'Download the diagram as PNG', group: 'Diagram', keywords: ['export', 'image', 'save', 'picture'], run: editor.onExportPng },
    { id: 'diagram:export-svg', title: 'Download the diagram as SVG', group: 'Diagram', keywords: ['export', 'vector', 'save'], run: editor.onExportSvg },
    { id: 'diagram:copy-png', title: 'Copy the diagram as PNG', group: 'Diagram', keywords: ['clipboard', 'image', 'picture'], run: editor.onCopyPng },
  ];
}
