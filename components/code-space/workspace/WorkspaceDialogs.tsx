'use client';

import { useEffect } from 'react';
import { ChevronLeft, File, Folder, Plus, Sparkles, Upload, X } from 'lucide-react';
import { ProviderConfig } from '@/components/agent/ProviderConfig';
import type { CodeSpaceProject } from '@/lib/code-space/core';
import type { DiffConfirmationState, FolderBrowserEntry, KnowledgeGraphSummary } from './types';

// Modal dialogs for the Code Space workspace. Each is a pure view over props; the workspace keeps the state.

/** Escape closes a dialog, as it does everywhere else in the app. */
function useEscapeKey(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

export function DiffConfirmationDialog({
  diffConfirmation,
  onDecision,
}: {
  diffConfirmation: DiffConfirmationState;
  onDecision: (decision: 'confirm' | 'cancel') => void;
}) {
  const handleDiffDecision = onDecision;
  return (

    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-[#2a2a2a] bg-[#181818] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#2a2a2a] p-5">
          <div>
            <h2 className="text-lg font-semibold">Review changes before validation</h2>
            <p className="mt-1 text-[12px] text-[#8b8b8b]">
              {diffConfirmation.files.length} file(s) changed · diff source:{' '}
              {diffConfirmation.isGit ? 'git' : 'in-memory change ledger (no git repo)'}. Confirm to run the project&apos;s
              detected validation, or cancel to revert every change.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleDiffDecision('cancel')}
            className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]"
            aria-label="Cancel and revert"
          >
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-5">
          <ul className="mb-3 flex flex-wrap gap-2">
            {diffConfirmation.files.map((file) => (
              <li
                key={file.path}
                className="rounded border border-[#2a2a2a] bg-[#202020] px-2 py-1 text-[11px] text-[#d4d4d4]"
              >
                {file.deleted ? '🗑 ' : ''}
                {file.path}
              </li>
            ))}
          </ul>
          <pre className="overflow-auto rounded-lg border border-[#2a2a2a] bg-[#0f0f0f] p-3 text-[11px] leading-relaxed text-[#cccccc]">
            {(diffConfirmation.unifiedDiff || '(no textual diff available)')
              .split('\n')
              .map((line, index) => (
                <span
                  key={index}
                  className={
                    line.startsWith('+') && !line.startsWith('+++')
                      ? 'block text-[#6ccf6c]'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'block text-[#e06c6c]'
                        : line.startsWith('@@')
                          ? 'block text-[#6c9ce0]'
                          : 'block'
                  }
                >
                  {line || ' '}
                </span>
              ))}
          </pre>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-[#2a2a2a] p-4">
          <button
            type="button"
            onClick={() => void handleDiffDecision('cancel')}
            className="rounded border border-[#2a2a2a] bg-[#252526] px-3 py-1.5 text-[13px] text-[#d4d4d4] hover:bg-[#2a2d2e]"
          >
            Cancel &amp; revert
          </button>
          <button
            type="button"
            onClick={() => void handleDiffDecision('confirm')}
            className="rounded bg-[#2d6cdf] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[#3a78e8]"
          >
            Confirm &amp; validate
          </button>
        </div>
      </div>
    </div>
  );
}

export function KnowledgeGraphDialog({
  graph,
  onClose,
}: {
  graph: KnowledgeGraphSummary;
  onClose: () => void;
}) {
  useEscapeKey(onClose);
  return (

    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex h-[88vh] w-full max-w-6xl flex-col rounded-xl border border-[#2a2a2a] bg-[#181818] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#2a2a2a] p-4">
          <div>
            <h2 className="text-lg font-semibold">Knowledge graph</h2>
            <p className="mt-1 text-[12px] text-[#8b8b8b]">
              {graph.nodeCount} files · {graph.edgeCount} import edges · interactive
              Graphify map of this project. Bright halo nodes are central modules.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]"
          >
            <X size={16} />
          </button>
        </div>
        <iframe
          title="Knowledge graph"
          src={graph.viewUrl}
          className="min-h-0 flex-1 rounded-b-xl border-0 bg-[#0f1115]"
          sandbox="allow-scripts allow-same-origin"
        />
      </div>
    </div>
  );
}

export function FolderBrowserDialog({
  folderBrowserRoot,
  folderBrowserParent,
  folderBrowserEntries,
  folderBrowserLoading,
  folderBrowserError,
  folderBrowserManualPath,
  setFolderBrowserManualPath,
  loadFolderBrowserEntries,
  closeFolderBrowser,
  handleFolderBrowserSelect,
}: {
  folderBrowserRoot: string;
  folderBrowserParent: string;
  folderBrowserEntries: FolderBrowserEntry[];
  folderBrowserLoading: boolean;
  folderBrowserError: string | null;
  folderBrowserManualPath: string;
  setFolderBrowserManualPath: (value: string) => void;
  loadFolderBrowserEntries: (root: string, parent?: string) => Promise<void>;
  closeFolderBrowser: () => void;
  handleFolderBrowserSelect: (absolutePath: string) => Promise<void>;
}) {
  useEscapeKey(closeFolderBrowser);
  return (

    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeFolderBrowser();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-[#2a2a2a] bg-[#181818] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Open local folder</h2>
            <p className="mt-1 text-[12px] text-[#8b8b8b]">
              Browse your machine&apos;s filesystem and pick a project root. The selected absolute path is used directly—no upload prompt required.
            </p>
          </div>
          <button type="button" onClick={closeFolderBrowser} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]">
            <X size={16} />
          </button>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            title="Up one level"
            onClick={() => {
              const next = folderBrowserParent.split('/').slice(0, -1).filter(Boolean).join('/');
              void loadFolderBrowserEntries(folderBrowserRoot, next);
            }}
            disabled={folderBrowserLoading || !folderBrowserParent}
            className="rounded border border-[#2a2a2a] bg-[#252526] p-1.5 text-[#d4d4d4] hover:bg-[#2a2d2e] disabled:opacity-40"
          >
            <ChevronLeft size={14} />
          </button>
          <input
            value={folderBrowserManualPath}
            onChange={(event) => setFolderBrowserManualPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                const next = folderBrowserManualPath.trim();
                if (!next) return;
                void loadFolderBrowserEntries(next, '');
              }
            }}
            placeholder="/absolute/path/to/folder"
            className="h-8 w-full rounded border border-[#2a2a2a] bg-[#1e1e1e] px-2 font-mono text-[11px] outline-none focus:border-accent/70"
          />
          <button
            type="button"
            onClick={() => {
              const next = folderBrowserManualPath.trim();
              if (!next) return;
              void loadFolderBrowserEntries(next, '');
            }}
            className="rounded border border-[#2a2a2a] bg-[#252526] px-3 py-1.5 text-[11px] hover:bg-[#2a2d2e]"
          >
            Go
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1 text-[11px] text-[#8b8b8b]">
          <span className="uppercase tracking-wider">Root</span>
          <span className="font-mono text-[11px] text-[#d4d4d4]">{folderBrowserRoot || '—'}</span>
          {folderBrowserParent && (
            <>
              <span className="text-[#555]">/</span>
              <span className="font-mono text-[11px] text-[#d4d4d4]">{folderBrowserParent}</span>
            </>
          )}
        </div>
        <div className="mt-3 min-h-[200px] flex-1 overflow-y-auto rounded border border-[#2a2a2a] bg-[#0f0f0f]">
          {folderBrowserLoading ? (
            <div className="p-4 text-[12px] text-[#8b8b8b]">Loading…</div>
          ) : folderBrowserError ? (
            <div className="p-4 text-[12px] text-red-300">{folderBrowserError}</div>
          ) : folderBrowserEntries.length === 0 ? (
            <div className="p-4 text-[12px] text-[#8b8b8b]">This folder is empty.</div>
          ) : (
            <ul className="divide-y divide-[#1f1f1f]">
              {folderBrowserEntries.map((entry) => (
                <li key={`${entry.type}:${entry.path}`}>
                  <button
                    type="button"
                    onClick={() => {
                      if (entry.type !== 'dir') return;
                      void loadFolderBrowserEntries(folderBrowserRoot, entry.path);
                    }}
                    disabled={entry.type !== 'dir'}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] hover:bg-[#1a1a1a] ${entry.type === 'dir' ? 'text-[#d4d4d4]' : 'cursor-default text-[#8b8b8b]'}`}
                  >
                    {entry.type === 'dir' ? (
                      <Folder size={14} className="text-accent-warm" />
                    ) : (
                      <File size={14} className="text-ink-400" />
                    )}
                    <span className="flex-1 truncate">{entry.name}</span>
                    <span className="text-[10px] uppercase tracking-wider text-[#6d6d6d]">{entry.type}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-[#8b8b8b]">
            Opens the folder currently shown above as a Code Space project.
          </span>
          <button
            type="button"
            onClick={closeFolderBrowser}
            className="rounded border border-[#2a2a2a] bg-[#252526] px-3 py-1.5 text-[12px] hover:bg-[#2a2d2e]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              const root = folderBrowserRoot;
              const parent = folderBrowserParent;
              const absolute = parent ? `${root.replace(/\/+$/, '')}/${parent}` : root;
              void handleFolderBrowserSelect(absolute);
            }}
            disabled={folderBrowserLoading || (!folderBrowserRoot && !folderBrowserParent)}
            className="rounded border border-accent/40 bg-accent/20 px-3 py-1.5 text-[12px] font-semibold text-accent hover:bg-accent/30 disabled:opacity-40"
          >
            Open this folder
          </button>
        </div>
      </div>
    </div>
  );
}

export function FreshStartDialog({
  zipSummary,
  error,
  onClose,
  onUploadZip,
  onBrainstorm,
}: {
  zipSummary: string | null;
  error: string | null;
  onClose: () => void;
  onUploadZip: (file: File) => void;
  onBrainstorm: () => void;
}) {
  useEscapeKey(onClose);
  return (

    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="w-full max-w-lg rounded-xl border border-[#2a2a2a] bg-[#181818] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Fresh Start</h2>
            <p className="mt-1 text-sm text-[#8b8b8b]">Upload the planning zip generated from Custom App, or brainstorm a new app there first.</p>
          </div>
          <button type="button" onClick={() => onClose()} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]"><X size={16} /></button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="cursor-pointer rounded-lg border border-accent/40 bg-accent/10 p-4 hover:bg-accent/20">
            <Upload className="mb-2 text-accent" size={22} />
            <div className="font-semibold">Upload Zip</div>
            <div className="mt-1 text-xs text-[#8b8b8b]">Validates planning/instruction markdown plus DSL/code files and starts a fresh-build session.</div>
            <input type="file" accept=".zip" className="hidden" onChange={(e) => e.target.files?.[0] && onUploadZip(e.target.files[0])} />
          </label>
          <button type="button" onClick={() => { onBrainstorm(); }} className="rounded-lg border border-[#2a2a2a] bg-[#252526] p-4 text-left hover:bg-[#2a2d2e]">
            <Sparkles className="mb-2 text-accent-warm" size={22} />
            <div className="font-semibold">Brainstorm App</div>
            <div className="mt-1 text-xs text-[#8b8b8b]">Go to Custom App and choose instruction/planning mode so the generated zip includes an app-planning .md file plus all DSL code files.</div>
          </button>
        </div>
        {zipSummary && <div className="mt-4 rounded border border-green-400/40 bg-green-400/10 p-3 text-sm text-green-200">{zipSummary}</div>}
        {error && <details className="mt-4 rounded border border-red-400/40 bg-red-400/10 p-3 text-sm text-red-200"><summary>Upload or workspace error</summary><div className="mt-2 whitespace-pre-wrap font-mono text-xs">{error}</div></details>}
      </div>
    </div>
  );
}

export function DeleteProjectDialog({
  projectToDelete,
  isDeletingProject,
  onClose,
  onConfirm,
}: {
  projectToDelete: CodeSpaceProject;
  isDeletingProject: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  useEscapeKey(onClose);
  return (

    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-[#2a2a2a] bg-[#181818] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Delete project</h2>
            <p className="mt-1 text-sm text-[#8b8b8b]">
              This removes <span className="font-semibold text-[#d4d4d4]">{projectToDelete.name}</span> from referencing by Codoptic permanently.
            </p>
          </div>
          <button type="button" onClick={() => onClose()} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]">
            <X size={16} />
          </button>
        </div>
        <div className="mt-4 text-[11px] text-[#8b8b8b]">
          <div>Project root:</div>
          <div className="font-mono text-[11px] text-[#d4d4d4]">{projectToDelete.rootPath ?? 'Unknown'}</div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => onClose()} className="rounded border border-[#2a2a2a] bg-[#252526] px-4 py-2 text-sm hover:bg-[#2a2d2e]">
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isDeletingProject}
            className="rounded bg-red-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {isDeletingProject ? 'Deleting…' : 'Delete project'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ProviderConfigDialog({
  codeSpaceInstruction,
  onInstructionChange,
  onClose,
  onAddPlugin,
}: {
  codeSpaceInstruction: string;
  onInstructionChange: (value: string) => void;
  onClose: () => void;
  onAddPlugin: () => void;
}) {
  useEscapeKey(onClose);
  return (

    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 sm:items-center"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="my-auto flex w-full max-w-md max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl border border-[#2a2a2a] bg-[#181818] shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="p-5 pb-0">
            <h2 className="text-lg font-semibold">Model Configs</h2>
            <p className="mt-1 text-sm text-[#8b8b8b]">Choose or validate the AI provider you want this session to use.</p>
          </div>
          <button type="button" onClick={() => onClose()} className="m-4 shrink-0 rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]"><X size={16} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-4">
          <ProviderConfig />
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => onAddPlugin()}
              className="inline-flex items-center gap-2 rounded-md border border-[#2a2a2a] bg-[#252526] px-3 py-1.5 text-xs font-semibold text-[#d4d4d4] hover:bg-[#2a2d2e]"
            >
              <Plus size={14} />
              Add Plugin
            </button>
          </div>
          <div className="mt-4 rounded-xl border border-[#2a2a2a] bg-[#111111] p-3">
            <label htmlFor="code-space-instruction" className="block text-[10px] uppercase tracking-widest text-[#8b8b8b]">
              Instruction
            </label>
            <textarea
              id="code-space-instruction"
              value={codeSpaceInstruction}
              onChange={(event) => onInstructionChange(event.target.value)}
              placeholder="Add your coding preferences, constraints, or style notes here."
              rows={4}
              className="mt-2 w-full rounded-md border border-[#2a2a2a] bg-[#181818] px-3 py-1 text-sm text-[#d4d4d4] outline-none transition-colors placeholder:text-[#5f5f5f] focus:border-accent/60 focus:bg-[#1c1c1c]"
            />
            <p className="mt-2 text-[11px] leading-4 text-[#8b8b8b]">
              Your custom instructions for the agent to follow.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
