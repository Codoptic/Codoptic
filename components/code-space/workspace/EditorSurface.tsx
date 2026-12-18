'use client';

import Editor, { type OnMount } from '@monaco-editor/react';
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
  activeProject: CodeSpaceProject | null;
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
  projectNameInput: string;
  setProjectNameInput: (value: string) => void;
  commitProjectRename: () => Promise<void>;
  renamingProjectId: string | null;
  activeProjectPreviewNodes: CodeSpaceTreeNode[];
  activeProjectPreviewSnapshot: CodeSpaceTreeNode[];
  activeProjectPreviewLoading: boolean;
  onFreshStart: () => void;
  onOpenFolderBrowser: () => void;
  onCloneGithub: () => Promise<void>;
}

export function EditorSurface(props: EditorSurfaceProps) {
  const {
    activeTab,
    activeTabPayload,
    activeTabProject,
    activeTabIsLoading,
    activeContent,
    activeProject,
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
    projectNameInput,
    setProjectNameInput,
    commitProjectRename,
    renamingProjectId,
    activeProjectPreviewNodes,
    activeProjectPreviewSnapshot,
    activeProjectPreviewLoading,
    onFreshStart,
    onOpenFolderBrowser,
    onCloneGithub,
  } = props;
  const openFolderBrowser = onOpenFolderBrowser;
  return (
  <div className="min-h-0 flex-1 bg-[#1e1e1e]">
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
            <div className="flex h-full items-center justify-center text-sm text-[#8b8b8b]">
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
        <div className="flex h-full items-center justify-center text-sm text-[#8b8b8b]">
          {activeTabIsLoading ? 'Loading file…' : 'Restoring file…'}
        </div>
      )
    ) : activeProject ? (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-3xl rounded-xl border border-[#2a2a2a] bg-[#181818] p-6 shadow-2xl">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <Code2 className="text-accent" size={30} />
              <h2 className="text-lg font-semibold text-[#d4d4d4]">Project Preview</h2>
              <p className="text-sm text-[#8b8b8b]">Preview the root folder before opening files or running tasks.</p>
            </div>
            <div className="text-xs uppercase tracking-wider text-[#6b6b6b]">{basename(activeProject.rootPath ?? activeProject.name)}</div>
          </div>
          <div className="mt-4 space-y-4 text-left">
            <div className="space-y-1">
              <label className="text-[12px] font-semibold text-[#bfbfbf]">Root folder name</label>
              <input
                value={projectNameInput}
                onChange={(e) => setProjectNameInput(e.target.value)}
                onBlur={() => void commitProjectRename()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void commitProjectRename();
                  }
                }}
              disabled={renamingProjectId === activeProject?.id}
                className="w-full rounded border border-[#2a2a2a] bg-[#121212] px-3 py-2 text-sm outline-none transition focus:border-accent/60"
              />
              <p className="text-[11px] text-[#6b6b6b]">Press Enter or leave the field to rename the folder on disk.</p>
            </div>
            <div className="space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-[#8b8b8b]">Preview</div>
              {activeProjectPreviewLoading ? (
                <div className="text-[12px] text-[#8b8b8b]">Loading preview…</div>
              ) : activeProjectPreviewSnapshot.length ? (
                <div className="space-y-1">
                  {activeProjectPreviewSnapshot.map((node) => (
                    <div key={node.path} className="flex items-center gap-2 rounded border border-[#2a2a2a] bg-[#1e1e1e] px-3 py-1 text-[12px] text-[#d4d4d4]">
                      {node.type === 'dir' ? <Folder size={14} className="text-accent-warm" /> : <File size={14} className="text-ink-400" />}
                      <span className="flex-1 truncate">{node.name}</span>
                      <span className="text-[10px] text-[#6d6d6d]">{node.type}</span>
                    </div>
                  ))}
                  {activeProjectPreviewNodes.length > activeProjectPreviewSnapshot.length && (
                    <div className="text-[11px] text-[#8b8b8b]">And {activeProjectPreviewNodes.length - activeProjectPreviewSnapshot.length} more item(s)…</div>
                  )}
                </div>
              ) : (
                <div className="text-[11px] text-[#8b8b8b]">The folder looks empty—add files to see them here.</div>
              )}
            </div>
            <div className="text-[11px] text-[#8b8b8b]">
              Root path: <span className="font-mono text-[11px] text-[#d4d4d4]">{activeProject.rootPath ?? 'Unknown'}</span>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              {/* Commented buttons hide the quick actions from the preview. */}
              {/*
              <button type="button" onClick={() => setLeftVisible(true)} className="rounded border border-[#2a2a2a] bg-[#252526] px-3 py-1.5 text-[11px] text-[#d4d4d4]">Show Explorer</button>
              <button type="button" onClick={() => activeProject && void loadTree(activeProject, '')} className="rounded border border-accent/40 bg-accent/15 px-3 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent/25">Refresh Preview</button>
              */}
            </div>
          </div>
        </div>
      </div>
    ) : (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-2xl rounded-xl border border-[#2a2a2a] bg-[#181818] p-7 text-center">
          <Wand2 className="mx-auto mb-3 text-accent" size={34} />
          <h2 className="text-xl font-semibold">Open a project to enter Code Space</h2>
          <p className="mt-2 text-sm text-[#8b8b8b]">Use Explorer to open a local folder, clone from GitHub, or start from Fresh Start.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button type="button" onClick={() => onFreshStart()} className="rounded border border-accent/40 bg-accent/15 px-4 py-2 text-sm font-semibold text-accent">Fresh Start</button>
            <button type="button" onClick={openFolderBrowser} className="rounded border border-[#2a2a2a] bg-[#252526] px-4 py-2 text-sm">Open Path</button>
            <button type="button" onClick={() => void onCloneGithub()} className="rounded border border-[#2a2a2a] bg-[#252526] px-4 py-2 text-sm">Clone GitHub</button>
          </div>
        </div>
      </div>
    )}
  </div>
  );
}
