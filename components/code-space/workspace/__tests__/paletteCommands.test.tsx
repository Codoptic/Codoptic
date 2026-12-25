import { describe, expect, it, vi } from 'vitest';
import { createSession } from '../helpers';
import { codeSpacePaletteCommands, type CodeSpacePaletteInput } from '../paletteCommands';

function input(overrides: Partial<CodeSpacePaletteInput> = {}): CodeSpacePaletteInput {
  const noop = vi.fn();
  return {
    sessions: [createSession('p1', 'Login fix'), { ...createSession('p1', 'Old chat'), archived: true }],
    activeSessionId: null,
    hasProject: true,
    isRunning: false,
    agentMode: 'code',
    filePaths: ['src/app.ts'],
    onNewConversation: noop,
    onSwitchConversation: noop,
    onChangeMode: noop,
    onStopRun: noop,
    onOpenModelSettings: noop,
    onCompareModels: noop,
    onImportSetup: noop,
    onOpenFile: noop,
    ...overrides,
  };
}

const byId = (commands: ReturnType<typeof codeSpacePaletteCommands>, id: string) => commands.find((command) => command.id === id);

describe('codeSpacePaletteCommands', () => {
  it('lists the stop action as disabled with the reason when no run is going', () => {
    const stop = byId(codeSpacePaletteCommands(input()), 'code:stop-run');
    expect(stop?.disabledReason).toBe('No run is in progress');
  });

  it('enables the stop action during a run and calls the stop handler', () => {
    const onStopRun = vi.fn();
    const stop = byId(codeSpacePaletteCommands(input({ isRunning: true, onStopRun })), 'code:stop-run');
    expect(stop?.disabledReason).toBeUndefined();
    stop?.run();
    expect(onStopRun).toHaveBeenCalledTimes(1);
  });

  it('switches to each conversation except archived ones, and disables the one already open', () => {
    const sessions = input().sessions;
    const commands = codeSpacePaletteCommands(input({ sessions, activeSessionId: sessions[0]!.id }));
    const switches = commands.filter((command) => command.group === 'Conversations');
    expect(switches.map((command) => command.title)).toEqual(['Switch to conversation: Login fix']);
    expect(switches[0]?.disabledReason).toBe('This conversation is already open');
  });

  it('will not change mode while a run is going, and says so', () => {
    const commands = codeSpacePaletteCommands(input({ isRunning: true, agentMode: 'code' }));
    expect(byId(commands, 'code:mode:plan')?.disabledReason).toBe('Wait for the run to finish');
  });

  it('marks the current mode as already in use and offers the others', () => {
    const commands = codeSpacePaletteCommands(input({ agentMode: 'code' }));
    expect(byId(commands, 'code:mode:code')?.disabledReason).toBe('Already in Code mode');
    expect(byId(commands, 'code:mode:ask')?.disabledReason).toBeUndefined();
  });

  it('offers the import of another agent setup, only with a project open', () => {
    const onImportSetup = vi.fn();
    byId(codeSpacePaletteCommands(input({ onImportSetup })), 'code:import-setup')?.run();
    expect(onImportSetup).toHaveBeenCalledTimes(1);
    expect(byId(codeSpacePaletteCommands(input({ hasProject: false })), 'code:import-setup')?.disabledReason).toBe('Open a project first');
  });

  it('lists files only when a project is open, and opens the chosen one', () => {
    const onOpenFile = vi.fn();
    const open = byId(codeSpacePaletteCommands(input({ onOpenFile })), 'code:file:src/app.ts');
    open?.run();
    expect(onOpenFile).toHaveBeenCalledWith('src/app.ts');
    expect(codeSpacePaletteCommands(input({ hasProject: false })).some((command) => command.group === 'Files')).toBe(false);
  });

  it('says a new conversation needs a project', () => {
    expect(byId(codeSpacePaletteCommands(input({ hasProject: false })), 'code:new-conversation')?.disabledReason).toBe('Open a project first');
  });
});
