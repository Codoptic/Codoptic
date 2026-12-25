'use client';

import { useEffect, useState } from 'react';
import { ChevronLeft, File, FileDiff, Folder, Plus, Sparkles, Upload, X } from 'lucide-react';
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
  // Closing only puts the review aside. The one way to undo the changes is the button that says so.
  const [aside, setAside] = useState(false);
  useEscapeKey(() => setAside(true));
  if (aside) {
    return (
      <button
        type="button"
        onClick={() => setAside(false)}
        className="fixed bottom-4 left-1/2 z-50 inline-flex min-h-11 -translate-x-1/2 items-center gap-2 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent shadow-2xl"
      >
        <FileDiff size={16} aria-hidden />
        Review {diffConfirmation.files.length === 1 ? '1 changed file' : `${diffConfirmation.files.length} changed files`}
      </button>
    );
  }
  return (

    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-ink-700 bg-ink-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-ink-700 p-5">
          <div>
            <h2 className="text-lg font-semibold">Review changes before validation</h2>
            <p className="mt-1 text-[13px] text-ink-400">
              {diffConfirmation.files.length} file(s) changed · diff source:{' '}
              {diffConfirmation.isGit ? 'git' : 'in-memory change ledger (no git repo)'}. Confirm to run the project&apos;s
              detected validation, or cancel to revert every change.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAside(true)}
            className="rounded p-1 text-ink-400 hover:bg-ink-800"
            aria-label="Decide later"
            title="Decide later"
          >
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-5">
          <ul className="mb-3 flex flex-wrap gap-2">
            {diffConfirmation.files.map((file) => (
              <li
                key={file.path}
                className="rounded border border-ink-700 bg-ink-850 px-2 py-1 text-[13px] text-ink-200"
              >
                {file.deleted ? '🗑 ' : ''}
                {file.path}
              </li>
            ))}
          </ul>
          <pre className="overflow-auto rounded-lg border border-ink-700 bg-ink-950 p-3 text-[13px] leading-relaxed text-ink-200">
            {(diffConfirmation.unifiedDiff || '(no textual diff available)')
              .split('\n')
              .map((line, index) => (
                <span
                  key={index}
                  className={
                    line.startsWith('+') && !line.startsWith('+++')
                      ? 'block text-accent-cool'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'block text-danger'
                        : line.startsWith('@@')
                          ? 'block text-accent'
                          : 'block'
                  }
                >
                  {line || ' '}
                </span>
              ))}
          </pre>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-ink-700 p-4">
          <button
            type="button"
            onClick={() => void handleDiffDecision('cancel')}
            className="rounded border border-ink-700 bg-ink-800 px-3 py-1.5 text-[13px] text-ink-200 hover:bg-ink-800"
          >
            Cancel &amp; revert
          </button>
          <button
            type="button"
            onClick={() => void handleDiffDecision('confirm')}
            className="rounded bg-accent px-3 py-1.5 text-[13px] font-medium text-on-accent hover:bg-accent"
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
      <div className="flex h-[88vh] w-full max-w-6xl flex-col rounded-xl border border-ink-700 bg-ink-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-ink-700 p-4">
          <div>
            <h2 className="text-lg font-semibold">Knowledge graph</h2>
            <p className="mt-1 text-[13px] text-ink-400">
              {graph.nodeCount} files · {graph.edgeCount} import edges · interactive
              Graphify map of this project. Bright halo nodes are central modules.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onClose()}
            className="rounded p-1 text-ink-400 hover:bg-ink-800"
          >
            <X size={16} />
          </button>
        </div>
        <iframe
          title="Knowledge graph"
          src={graph.viewUrl}
          className="min-h-0 flex-1 rounded-b-xl border-0 bg-ink-900"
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
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-ink-700 bg-ink-900 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Open local folder</h2>
            <p className="mt-1 text-[13px] text-ink-400">
              Browse your machine&apos;s filesystem and pick a project root. The selected absolute path is used directly—no upload prompt required.
            </p>
          </div>
          <button type="button" onClick={closeFolderBrowser} className="rounded p-1 text-ink-400 hover:bg-ink-800">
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
            className="rounded border border-ink-700 bg-ink-800 p-1.5 text-ink-200 hover:bg-ink-800 disabled:opacity-40"
          >
            <ChevronLeft size={14} />
          </button>
          <input
            aria-label="Folder path" value={folderBrowserManualPath}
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
            className="h-8 w-full rounded border border-ink-700 bg-ink-850 px-2 font-mono text-[13px] outline-none focus:border-accent/70"
          />
          <button
            type="button"
            onClick={() => {
              const next = folderBrowserManualPath.trim();
              if (!next) return;
              void loadFolderBrowserEntries(next, '');
            }}
            className="rounded border border-ink-700 bg-ink-800 px-3 py-1.5 text-[13px] hover:bg-ink-800"
          >
            Go
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1 text-[13px] text-ink-400">
          <span className="">Root</span>
          <span className="font-mono text-[13px] text-ink-200">{folderBrowserRoot || '—'}</span>
          {folderBrowserParent && (
            <>
              <span className="text-ink-500">/</span>
              <span className="font-mono text-[13px] text-ink-200">{folderBrowserParent}</span>
            </>
          )}
        </div>
        <div className="mt-3 min-h-[200px] flex-1 overflow-y-auto rounded border border-ink-700 bg-ink-950">
          {folderBrowserLoading ? (
            <div className="p-4 text-[13px] text-ink-400">Loading…</div>
          ) : folderBrowserError ? (
            <div className="p-4 text-[13px] text-danger">{folderBrowserError}</div>
          ) : folderBrowserEntries.length === 0 ? (
            <div className="p-4 text-[13px] text-ink-400">This folder is empty.</div>
          ) : (
            <ul className="divide-y divide-ink-800">
              {folderBrowserEntries.map((entry) => (
                <li key={`${entry.type}:${entry.path}`}>
                  <button
                    type="button"
                    onClick={() => {
                      if (entry.type !== 'dir') return;
                      void loadFolderBrowserEntries(folderBrowserRoot, entry.path);
                    }}
                    disabled={entry.type !== 'dir'}
                    className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-ink-900 ${entry.type === 'dir' ? 'text-ink-200' : 'cursor-default text-ink-400'}`}
                  >
                    {entry.type === 'dir' ? (
                      <Folder size={14} className="text-accent-warm" />
                    ) : (
                      <File size={14} className="text-ink-400" />
                    )}
                    <span className="flex-1 truncate">{entry.name}</span>
                    <span className="text-[13px] text-ink-500">{entry.type}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[13px] text-ink-400">
            Opens the folder currently shown above as a Code Space project.
          </span>
          <button
            type="button"
            onClick={closeFolderBrowser}
            className="rounded border border-ink-700 bg-ink-800 px-3 py-1.5 text-[13px] hover:bg-ink-800"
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
            className="rounded border border-accent/40 bg-accent/20 px-3 py-1.5 text-[13px] font-semibold text-accent hover:bg-accent/30 disabled:opacity-40"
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
      <div className="w-full max-w-lg rounded-xl border border-ink-700 bg-ink-900 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Fresh Start</h2>
            <p className="mt-1 text-sm text-ink-400">Upload the planning zip generated from Custom App, or brainstorm a new app there first.</p>
          </div>
          <button type="button" onClick={() => onClose()} className="rounded p-1 text-ink-400 hover:bg-ink-800"><X size={16} /></button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="cursor-pointer rounded-lg border border-accent/40 bg-accent/10 p-4 hover:bg-accent/20">
            <Upload className="mb-2 text-accent" size={22} />
            <div className="font-semibold">Upload Zip</div>
            <div className="mt-1 text-xs text-ink-400">Validates planning/instruction markdown plus DSL/code files and starts a fresh-build session.</div>
            <input type="file" accept=".zip" className="hidden" onChange={(e) => e.target.files?.[0] && onUploadZip(e.target.files[0])} />
          </label>
          <button type="button" onClick={() => { onBrainstorm(); }} className="rounded-lg border border-ink-700 bg-ink-800 p-4 text-left hover:bg-ink-800">
            <Sparkles className="mb-2 text-accent-warm" size={22} />
            <div className="font-semibold">Brainstorm App</div>
            <div className="mt-1 text-xs text-ink-400">Go to Custom App and choose instruction/planning mode so the generated zip includes an app-planning .md file plus all DSL code files.</div>
          </button>
        </div>
        {zipSummary && <div className="mt-4 rounded border border-accent-cool/40 bg-accent-cool/10 p-3 text-sm text-accent-cool">{zipSummary}</div>}
        {error && <details className="mt-4 rounded border border-danger/40 bg-danger/10 p-3 text-sm text-danger"><summary>Upload or workspace error</summary><div className="mt-2 whitespace-pre-wrap font-mono text-xs">{error}</div></details>}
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
      <div className="w-full max-w-md rounded-xl border border-ink-700 bg-ink-900 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Delete project</h2>
            <p className="mt-1 text-sm text-ink-400">
              This removes <span className="font-semibold text-ink-200">{projectToDelete.name}</span> from referencing by Codoptic permanently.
            </p>
          </div>
          <button type="button" onClick={() => onClose()} className="rounded p-1 text-ink-400 hover:bg-ink-800">
            <X size={16} />
          </button>
        </div>
        <div className="mt-4 text-[13px] text-ink-400">
          <div>Project root:</div>
          <div className="font-mono text-[13px] text-ink-200">{projectToDelete.rootPath ?? 'Unknown'}</div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => onClose()} className="rounded border border-ink-700 bg-ink-800 px-4 py-2 text-sm hover:bg-ink-800">
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isDeletingProject}
            className="rounded bg-danger px-4 py-2 text-sm font-semibold text-on-accent disabled:opacity-50"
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
  onImportSetup,
}: {
  codeSpaceInstruction: string;
  onInstructionChange: (value: string) => void;
  onClose: () => void;
  onAddPlugin: () => void;
  onImportSetup: () => void;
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
      <div className="my-auto flex w-full max-w-md max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl border border-ink-700 bg-ink-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="p-5 pb-0">
            <h2 className="text-lg font-semibold">Model Configs</h2>
            <p className="mt-1 text-sm text-ink-400">Choose or validate the AI provider you want this session to use.</p>
          </div>
          <button type="button" onClick={() => onClose()} className="m-4 shrink-0 rounded p-1 text-ink-400 hover:bg-ink-800"><X size={16} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-4">
          <ProviderConfig />
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => onImportSetup()}
              className="inline-flex items-center gap-2 rounded-md border border-ink-700 bg-ink-800 px-3 py-1.5 text-xs font-semibold text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              Import from other agents
            </button>
            <button
              type="button"
              onClick={() => onAddPlugin()}
              className="inline-flex items-center gap-2 rounded-md border border-ink-700 bg-ink-800 px-3 py-1.5 text-xs font-semibold text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <Plus size={14} />
              Add Plugin
            </button>
          </div>
          <div className="mt-4 rounded-xl border border-ink-700 bg-ink-950 p-3">
            <label htmlFor="code-space-instruction" className="block text-[13px] text-ink-400">
              Instruction
            </label>
            <textarea
              id="code-space-instruction"
              value={codeSpaceInstruction}
              onChange={(event) => onInstructionChange(event.target.value)}
              placeholder="Add your coding preferences, constraints, or style notes here."
              rows={4}
              className="mt-2 w-full rounded-md border border-ink-700 bg-ink-900 px-3 py-1 text-sm text-ink-200 outline-none transition-colors placeholder:text-ink-500 focus:border-accent/60 focus:bg-ink-850"
            />
            <p className="mt-2 text-[13px] leading-4 text-ink-400">
              Your custom instructions for the agent to follow.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
