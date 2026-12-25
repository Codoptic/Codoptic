import type { PaletteCommand } from '@/components/command-palette/CommandPaletteProvider';
import { CODE_SPACE_AGENT_MODES, getCodeSpaceAgentModeMeta, type CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

export interface CodeSpacePaletteInput {
  sessions: CodeSpaceAgentSession[];
  activeSessionId: string | null;
  hasProject: boolean;
  isRunning: boolean;
  agentMode: CodeSpaceAgentMode;
  filePaths: readonly string[];
  onNewConversation: () => void;
  onSwitchConversation: (sessionId: string) => void;
  onChangeMode: (mode: CodeSpaceAgentMode) => void;
  onStopRun: () => void;
  onOpenModelSettings: () => void;
  onCompareModels: () => void;
  onImportSetup: () => void;
  onOpenFile: (filePath: string) => void;
}

/**
 * Code Space actions for the command palette. An action that cannot run now stays listed with the reason
 * (for example "No run is in progress"), so the person can see it exists and why it is off.
 */
export function codeSpacePaletteCommands(input: CodeSpacePaletteInput): PaletteCommand[] {
  const commands: PaletteCommand[] = [];

  commands.push({
    id: 'code:new-conversation',
    title: 'New conversation',
    group: 'Code Space',
    keywords: ['chat', 'session', 'thread', 'fresh', 'clear'],
    disabledReason: input.hasProject ? undefined : 'Open a project first',
    run: input.onNewConversation,
  });

  for (const session of input.sessions) {
    if (session.archived) continue;
    const title = session.title.trim() || 'New coding session';
    commands.push({
      id: `code:conversation:${session.id}`,
      title: `Switch to conversation: ${title}`,
      group: 'Conversations',
      keywords: ['conversation', 'session', 'chat', 'thread'],
      disabledReason: session.id === input.activeSessionId ? 'This conversation is already open' : undefined,
      run: () => input.onSwitchConversation(session.id),
    });
  }

  for (const mode of CODE_SPACE_AGENT_MODES) {
    const label = getCodeSpaceAgentModeMeta(mode).label;
    commands.push({
      id: `code:mode:${mode}`,
      title: `Change mode to ${label}`,
      group: 'Code Space',
      keywords: ['mode', 'ask', 'plan', 'code', 'read only'],
      disabledReason:
        input.isRunning ? 'Wait for the run to finish' : mode === input.agentMode ? `Already in ${label} mode` : undefined,
      run: () => input.onChangeMode(mode),
    });
  }

  commands.push({
    id: 'code:stop-run',
    title: 'Stop the run',
    group: 'Code Space',
    keywords: ['cancel', 'abort', 'halt', 'interrupt'],
    disabledReason: input.isRunning ? undefined : 'No run is in progress',
    run: input.onStopRun,
  });

  commands.push({
    id: 'code:model-settings',
    title: 'Open model settings',
    group: 'Code Space',
    keywords: ['settings', 'provider', 'api key', 'model', 'endpoint', 'configure'],
    run: input.onOpenModelSettings,
  });

  commands.push({
    id: 'code:compare-models',
    title: 'Compare models on a task',
    group: 'Code Space',
    keywords: ['comparison', 'try', 'race', 'worktree', 'several', 'models'],
    disabledReason: input.hasProject ? undefined : 'Open a project first',
    run: input.onCompareModels,
  });

  commands.push({
    id: 'code:import-setup',
    title: 'Import setup from other agents',
    group: 'Code Space',
    keywords: ['import', 'claude', 'codex', 'cursor', 'skills', 'agents', 'commands', 'mcp', 'tool servers'],
    disabledReason: input.hasProject ? undefined : 'Open a project first',
    run: input.onImportSetup,
  });

  if (input.hasProject) {
    for (const filePath of input.filePaths) {
      commands.push({
        id: `code:file:${filePath}`,
        title: `Open ${filePath}`,
        group: 'Files',
        keywords: ['file', 'open', 'edit'],
        run: () => input.onOpenFile(filePath),
      });
    }
  }

  return commands;
}
