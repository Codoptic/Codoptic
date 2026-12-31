import { describe, expect, it, vi } from 'vitest';
import { shellPaletteCommands, type EditorPaletteActions } from '../shellPaletteCommands';

const editor = (): EditorPaletteActions => ({
  isEditorVisible: true,
  isInspectorVisible: false,
  onToggleEditor: vi.fn(),
  onToggleInspector: vi.fn(),
  onFitView: vi.fn(),
  onResetLayout: vi.fn(),
  onExportPng: vi.fn(),
  onExportSvg: vi.fn(),
  onCopyPng: vi.fn(),
});

describe('shellPaletteCommands', () => {
  it('offers a page for every mode, and says which page is already open', () => {
    const commands = shellPaletteCommands({ mode: 'runs', theme: 'dark', go: vi.fn(), toggleTheme: vi.fn(), editor: null });
    const pages = commands.filter((command) => command.group === 'Pages');
    expect(pages).toHaveLength(12);
    expect(pages.find((command) => command.id === 'page:costudio')?.title).toBe('Go to Costudio');
    expect(pages.find((command) => command.id === 'page:design')?.title).toBe('Go to Codesign');
    expect(pages.find((command) => command.id === 'page:analytics')).toBeDefined();
    expect(pages.find((command) => command.id === 'page:tic')).toBeDefined();
    expect(pages.find((command) => command.id === 'page:runs')?.disabledReason).toBe('You are on this page');
    expect(pages.find((command) => command.id === 'page:editor')?.disabledReason).toBeUndefined();
  });

  it('navigates to the chosen page', () => {
    const go = vi.fn();
    const commands = shellPaletteCommands({ mode: 'runs', theme: 'dark', go, toggleTheme: vi.fn(), editor: null });
    commands.find((command) => command.id === 'page:code-space')?.run();
    expect(go).toHaveBeenCalledWith('code-space');
  });

  it('names the theme it will switch to', () => {
    const dark = shellPaletteCommands({ mode: 'runs', theme: 'dark', go: vi.fn(), toggleTheme: vi.fn(), editor: null });
    expect(dark.find((command) => command.id === 'theme:toggle')?.title).toBe('Switch to the light theme');
  });

  it('adds the diagram actions only on the diagram page', () => {
    const withEditor = shellPaletteCommands({ mode: 'editor', theme: 'dark', go: vi.fn(), toggleTheme: vi.fn(), editor: editor() });
    expect(withEditor.some((command) => command.id === 'diagram:fit-view')).toBe(true);
    expect(withEditor.find((command) => command.id === 'diagram:toggle-inspector')?.title).toBe('Show the inspector');
    const elsewhere = shellPaletteCommands({ mode: 'code-space', theme: 'dark', go: vi.fn(), toggleTheme: vi.fn(), editor: editor() });
    expect(elsewhere.some((command) => command.group === 'Diagram')).toBe(false);
  });
});

describe('research in the command palette', () => {
  it('offers a way to start or find research on the runs page', () => {
    const openResearch = vi.fn();
    const commands = shellPaletteCommands({ mode: 'code-space', theme: 'dark', go: vi.fn(), toggleTheme: vi.fn(), editor: null, openResearch });
    const research = commands.find((command) => command.id === 'research:open');
    expect(research?.title).toBe('Start or find research');
    expect(research?.keywords).toEqual(expect.arrayContaining(['research', 'report']));
    research?.run();
    expect(openResearch).toHaveBeenCalledTimes(1);
  });

  it('leaves research out when the page cannot open it', () => {
    const commands = shellPaletteCommands({ mode: 'code-space', theme: 'dark', go: vi.fn(), toggleTheme: vi.fn(), editor: null });
    expect(commands.some((command) => command.id === 'research:open')).toBe(false);
  });
});
