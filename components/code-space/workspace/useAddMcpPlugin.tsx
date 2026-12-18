'use client';

import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { Globe, Server } from 'lucide-react';
import type { useAppDialogs } from '@/components/shared/useAppDialogs';

type UseAppDialogs = ReturnType<typeof useAppDialogs>;
import type { CodeSpaceEditorTab, CodeSpaceProject } from '@/lib/code-space/core';
import type { FilePayload } from './types';

type PromptDialog = UseAppDialogs['prompt'];
type AlertDialog = UseAppDialogs['alert'];

/** "Add Plugin" in the model config dialog: writes an mcp.json template and ignores it in git. */
export function useAddMcpPlugin(params: {
  activeProject: CodeSpaceProject | null;
  tabs: CodeSpaceEditorTab[];
  setTabs: Dispatch<SetStateAction<CodeSpaceEditorTab[]>>;
  setFileContents: Dispatch<SetStateAction<Record<string, FilePayload>>>;
  loadFilePayload: (project: CodeSpaceProject, filePath: string) => Promise<FilePayload>;
  writeProjectFile: (project: CodeSpaceProject, filePath: string, content: string) => Promise<{ hash?: string }>;
  openFile: (project: CodeSpaceProject, filePath: string, options?: { preview?: boolean }) => Promise<void>;
  loadTree: (project: CodeSpaceProject, folderPath?: string) => Promise<void>;
  openPromptDialog: PromptDialog;
  openAlertDialog: AlertDialog;
  setError: (message: string | null) => void;
}) {
  const { activeProject, tabs, setTabs, setFileContents, loadFilePayload, writeProjectFile, openFile, loadTree, openPromptDialog, openAlertDialog, setError } = params;

  return useCallback(async () => {
    const project = activeProject;
    if (!project?.rootPath) {
      await openAlertDialog({
        title: 'No Code Space project',
        message: 'Open a Code Space project before adding an MCP plugin.',
        variant: 'error',
      });
      return;
    }

    const serverKind = await openPromptDialog({
      title: 'Add MCP plugin',
      description: 'Choose how the MCP server connects.',
      label: 'MCP server type',
      choices: [
        {
          value: 'local',
          label: 'Local command',
          description: 'Run the server from a local command on this machine.',
          icon: <Server size={16} />,
        },
        {
          value: 'url',
          label: 'Remote URL',
          description: 'Connect to an MCP server hosted behind a URL.',
          icon: <Globe size={16} />,
        },
      ],
    });
    if (!serverKind) return;

    const isLocal = serverKind.trim().toLowerCase() === 'local';
    const mcpConfig = isLocal
      ? {
          mcpServers: {
            'tool-name': {
              command: 'node',
              args: ['/absolute/path/to/server/index.js'],
              env: { API_KEY: 'your_api_key_here', DATABASE_URL: 'localhost:5432' },
            },
          },
        }
      : {
          mcpServers: {
            'my-secure-remote-server': {
              url: 'https://yourdomain.com',
              headers: { Authorization: 'Bearer YOUR_SECRET_API_TOKEN', 'X-Custom-Header': 'CustomValue' },
            },
          },
        };

    try {
      await writeProjectFile(project, 'mcp.json', `${JSON.stringify(mcpConfig, null, 2)}\n`);

      let gitignore = '';
      let nextGitignoreContent: string | null = null;
      let nextGitignoreHash = '';
      try {
        gitignore = (await loadFilePayload(project, '.gitignore')).content;
      } catch {
        gitignore = '';
      }
      const gitignoreLines = gitignore.split(/\r?\n/);
      if (!gitignoreLines.some((line) => line.trim() === 'mcp.json')) {
        const prefix = gitignore.trimEnd();
        nextGitignoreContent = `${prefix}${prefix ? '\n' : ''}mcp.json\n`;
        nextGitignoreHash = (await writeProjectFile(project, '.gitignore', nextGitignoreContent)).hash ?? '';
      }

      const data = await loadFilePayload(project, 'mcp.json');
      if (nextGitignoreContent) {
        setTabs((current) =>
          current.map((tab) =>
            tab.projectId === project.id && tab.path === '.gitignore'
              ? { ...tab, contentHash: nextGitignoreHash, dirty: false, lastOpenedAt: Date.now() }
              : tab,
          ),
        );
      }
      setFileContents((current) => {
        const next = { ...current };
        for (const tab of tabs) {
          if (tab.projectId === project.id && tab.path === 'mcp.json') next[tab.id] = data;
          if (nextGitignoreContent && tab.projectId === project.id && tab.path === '.gitignore') {
            next[tab.id] = { path: '.gitignore', content: nextGitignoreContent, hash: nextGitignoreHash, modifiedAt: Date.now() };
          }
        }
        return next;
      });
      await openFile(project, 'mcp.json', { preview: false });
      await loadTree(project, '');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [activeProject, loadFilePayload, loadTree, openAlertDialog, openFile, openPromptDialog, setError, setFileContents, setTabs, tabs, writeProjectFile]);
}
