'use client';

import Editor, { type OnMount } from '@monaco-editor/react';
import '@/lib/util/monacoLoader';
import type { MutableRefObject } from 'react';
import { Code2, File, Folder, Wand2 } from 'lucide-react';
import { CodeSpaceMarkdownPreview } from '@/components/code-space/CodeSpaceMarkdownPreview';
import { InlinePatchReview } from '@/components/code-space/InlinePatchReview';
import type { CodeSpaceEditorTab, CodeSpaceProject, CodeSpaceTreeNode } from '@/lib/code-space/core';
import { basename } from './helpers';
import type { FilePayload } from './types';
import type { CodeSpacePendingDiff } from '../diffHunks';

type MonacoApi = Parameters<OnMount>[1];

export interface EditorSurfaceProps {
  activeTab: CodeSpaceEditorTab | null;
  activeTabPayload: FilePayload | null;
  activeTabProject: CodeSpaceProject | null;
  activeTabIsLoading: boolean;
  activeContent: string;
  activePendingDiff: CodeSpacePendingDiff | null;
  theme: 'light' | 'dark';
  minimapEnabled: boolean;
  wordWrap: boolean;
  monacoRef: MutableRefObject<MonacoApi | null>;
  acceptPendingHunk: (diffId: string, hunkId: string, afterContent?: string) => Promise<void>;
  rejectPendingHunk: (diffId: string, hunkId: string) => void;
  acceptAllPendingHunks: (diffId: string) => Promise<void>;
  rejectAllPendingHunks: (diffId: string) => void;
  openFile: (project: CodeSpaceProject, filePath: string, options?: { preview?: boolean }) => Promise<void>;
  onEditorChange: (value?: string) => void;
  onEditorMount: OnMount;
}

export function EditorSurface(props: EditorSurfaceProps) {
  const {
    activeTab,
    activeTabPayload,
    activeTabProject,
    activeTabIsLoading,
    activeContent,
    activePendingDiff,
    theme,
    minimapEnabled,
    wordWrap,
    monacoRef,
    acceptPendingHunk,
    rejectPendingHunk,
    acceptAllPendingHunks,
    rejectAllPendingHunks,
    openFile,
    onEditorChange,
    onEditorMount,
  } = props;
  return (
  <div className="min-h-0 flex-1 bg-ink-850">
    {activeTab ? (
      activeTabPayload ? (
        activePendingDiff ? (
          <InlinePatchReview
            filePath={activeTab.path}
            language={activeTab.language}
            theme={theme === 'light' ? 'codoptic-light' : 'codoptic-dark'}
            diff={activePendingDiff}
            minimapEnabled={minimapEnabled}
            wordWrap={wordWrap}
            onAcceptHunk={(hunkId, afterContent) =>
              void acceptPendingHunk(activePendingDiff.diffId, hunkId, afterContent)
            }
            onRejectHunk={(hunkId) => rejectPendingHunk(activePendingDiff.diffId, hunkId)}
            onAcceptAll={() => void acceptAllPendingHunks(activePendingDiff.diffId)}
            onRejectAll={() => rejectAllPendingHunks(activePendingDiff.diffId)}
            onEditorMount={(_, monaco) => {
              monacoRef.current = monaco;
            }}
          />
        ) : activeTab.language === 'markdown' && activeTab.preview ? (
          activeTabProject ? (
            <CodeSpaceMarkdownPreview
              project={activeTabProject}
              filePath={activeTab.path}
              markdown={activeContent}
              theme={theme}
              onOpenFile={(filePath, options) => {
                if (!activeTabProject) return;
                void openFile(activeTabProject, filePath, options);
              }}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-ink-400">
              {activeTabIsLoading ? 'Loading file…' : 'Restoring file…'}
            </div>
          )
        ) : (
          <Editor
            height="100%"
            theme={theme === 'light' ? 'codoptic-light' : 'codoptic-dark'}
            language={activeTab.language}
            path={`${activeTab.projectId}/${activeTab.path}`}
            value={activeContent}
            onChange={onEditorChange}
            onMount={onEditorMount}
            options={{
              readOnly: activeTab.path.includes('/generated/'),
              minimap: { enabled: minimapEnabled },
              wordWrap: wordWrap ? 'on' : 'off',
              fontSize: 13,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              lineNumbers: 'on',
              folding: true,
              bracketPairColorization: { enabled: true },
              guides: { indentation: true, bracketPairs: true },
              renderWhitespace: 'selection',
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        )
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-ink-400">
          {activeTabIsLoading ? 'Loading file…' : 'Restoring file…'}
        </div>
      )
    ) : (
      <p className="flex h-full items-center justify-center px-6 text-center text-[13px] text-ink-400">Choose a file to read or edit it.</p>
    )}
  </div>
  );
}
