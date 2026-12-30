'use client';

import { ArrowUp, ChevronRight, CornerDownLeft, File, Folder, FolderCheck, Import, Plug, Sparkles, Trash2, Upload } from 'lucide-react';
import { ModelRow } from '@/components/settings/ModelRow';
import { Button, Dialog, IconButton } from '@/components/ui';
import { folderName, type RecentFolder } from '@/lib/code-space/client/recentFolders';
import type { CodeSpaceProject } from '@/lib/code-space/core';
import type { FolderBrowserEntry, KnowledgeGraphSummary } from './types';

// The dialogs of Code Space. Each only draws its props; the workspace keeps the state.

export function KnowledgeGraphDialog({ graph, onClose }: { graph: KnowledgeGraphSummary; onClose: () => void }) {
  return (
    <Dialog title="Knowledge graph" description={`${graph.nodeCount} files and ${graph.edgeCount} links between them. The brightest are the ones most others use.`} width={1200} onClose={onClose}>
      <iframe title="Knowledge graph" src={graph.viewUrl} className="-mx-5 -my-4 block h-[72dvh] w-[calc(100%+40px)] border-0 bg-ink-900" sandbox="allow-scripts allow-same-origin" />
    </Dialog>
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
  recentFolders = [],
  openRecentFolder,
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
  recentFolders?: RecentFolder[];
  openRecentFolder?: (absolutePath: string) => Promise<void>;
}) {
  const here = folderBrowserParent ? `${folderBrowserRoot.replace(/\/+$/, '')}/${folderBrowserParent}` : folderBrowserRoot;
  const goToTyped = () => {
    const typed = folderBrowserManualPath.trim();
    if (typed) void loadFolderBrowserEntries(typed, '');
  };
  return (
    <Dialog
      title="Open a folder"
      description="Go into the project's folder, then open it. The agent works only inside it."
      width={640}
      onClose={closeFolderBrowser}
      actions={
        <>
          <span className="mr-auto min-w-0 max-w-full truncate font-mono text-[13px] text-ink-400" title={here}>{here || 'No folder yet'}</span>
          <Button icon={FolderCheck} tone="go" filled disabled={folderBrowserLoading || !here} onClick={() => void handleFolderBrowserSelect(here)}>Open this folder</Button>
        </>
      }
    >
      {recentFolders.length > 0 && openRecentFolder && (
        <section aria-label="Recent folders" className="mb-3">
          <h3 className="mb-1 text-[13px] text-ink-400">Recent folders</h3>
          <ul className="space-y-1">
            {recentFolders.map((item) => (
              <li key={item.path}>
                <button type="button" title={item.path} disabled={folderBrowserLoading} onClick={() => void openRecentFolder(item.path)} className="ui-row flex min-h-9 w-full items-center gap-2 rounded-md border border-ink-700 bg-ink-850 px-3 text-left text-[13px] text-ink-100 hover:border-accent disabled:opacity-50">
                  <Folder size={16} aria-hidden className="shrink-0 text-accent-warm" />
                  <span className="shrink-0">{folderName(item.path)}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-500">{item.path}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          goToTyped();
        }}
      >
        <IconButton
          icon={ArrowUp}
          label="Up one folder"
          disabled={folderBrowserLoading || !folderBrowserParent}
          onClick={() => void loadFolderBrowserEntries(folderBrowserRoot, folderBrowserParent.split('/').slice(0, -1).filter(Boolean).join('/'))}
        />
        <input
          aria-label="Folder path"
          value={folderBrowserManualPath}
          onChange={(event) => setFolderBrowserManualPath(event.target.value)}
          placeholder="/path/to/folder"
          className="h-9 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 font-mono text-[13px] text-ink-100 placeholder:text-ink-500"
        />
        <IconButton icon={CornerDownLeft} type="submit" label="Go to this path" tone="go" disabled={!folderBrowserManualPath.trim()} />
      </form>
      <div className="mt-3 min-h-[240px] overflow-hidden rounded-lg border border-ink-700 bg-ink-950">
        {folderBrowserLoading ? (
          <p role="status" className="p-4 text-ink-400">Loading…</p>
        ) : folderBrowserError ? (
          <p role="alert" className="p-4 text-danger">{folderBrowserError}</p>
        ) : folderBrowserEntries.length === 0 ? (
          <p className="p-4 text-ink-400">This folder is empty.</p>
        ) : (
          <ul className="p-1">
            {folderBrowserEntries.map((entry) => (
              <li key={`${entry.type}:${entry.path}`}>
                {entry.type === 'dir' ? (
                  <button type="button" onClick={() => void loadFolderBrowserEntries(folderBrowserRoot, entry.path)} className="ui-row flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-ink-200 hover:bg-ink-800 hover:text-ink-100">
                    <Folder size={16} aria-hidden className="shrink-0 text-accent-warm" />
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                    <ChevronRight size={14} aria-hidden className="text-ink-500" />
                  </button>
                ) : (
                  <span className="flex min-h-8 items-center gap-2 px-2 text-[13px] text-ink-400">
                    <File size={16} aria-hidden className="shrink-0" />
                    <span className="min-w-0 truncate">{entry.name}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

const CHOICE = 'ui-row flex w-full cursor-pointer items-start gap-3 rounded-lg border border-ink-700 bg-ink-850 p-4 text-left hover:border-accent focus-within:border-accent';

export function FreshStartDialog({ zipSummary, error, onClose, onUploadZip, onBrainstorm }: { zipSummary: string | null; error: string | null; onClose: () => void; onUploadZip: (file: File) => void; onBrainstorm: () => void }) {
  return (
    <Dialog title="Start something new" description="Build an app that doesn't exist yet, from a plan." onClose={onClose}>
      <div className="grid gap-2">
        <button type="button" onClick={onBrainstorm} className={CHOICE}>
          <Sparkles size={20} aria-hidden className="mt-0.5 shrink-0 text-accent-warm" />
          <span>
            <span className="block font-semibold text-ink-100">Plan it from an idea</span>
            <span className="mt-0.5 block text-ink-400">Describe the app. Codoptic writes the plan and its diagrams, which you bring back here to build.</span>
          </span>
        </button>
        <label className={CHOICE}>
          <Upload size={20} aria-hidden className="mt-0.5 shrink-0 text-accent" />
          <span>
            <span className="block font-semibold text-ink-100">Use a plan I have</span>
            <span className="mt-0.5 block text-ink-400">Choose the .zip that planning gave you: a written plan with its diagrams or code.</span>
          </span>
          <input type="file" accept=".zip" className="sr-only" onChange={(event) => event.target.files?.[0] && onUploadZip(event.target.files[0])} />
        </label>
      </div>
      {zipSummary && <p role="status" className="mt-3 text-accent-cool">{zipSummary}</p>}
      {error && <p role="alert" className="mt-3 whitespace-pre-wrap break-words text-danger">{error}</p>}
    </Dialog>
  );
}

export function DeleteProjectDialog({ projectToDelete, isDeletingProject, onClose, onConfirm }: { projectToDelete: CodeSpaceProject; isDeletingProject: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      title={`Remove “${projectToDelete.name}”?`}
      description="Codoptic stops listing this project and its conversations. The folder and its files stay on your disk."
      width={460}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button icon={Trash2} tone="stop" filled busy={isDeletingProject} onClick={onConfirm}>Remove project</Button>
        </>
      }
    >
      <p className="break-all font-mono text-[13px] text-ink-400">{projectToDelete.rootPath ?? 'Its folder is not known.'}</p>
    </Dialog>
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
  return (
    <Dialog
      title="Model and instructions"
      onClose={onClose}
      actions={
        <>
          <IconButton icon={Import} label="Import from other agents" tip="Import from other agents" onClick={onImportSetup} />
          <IconButton icon={Plug} tone="go" label="Add a plugin" tip="Add a plugin" onClick={onAddPlugin} />
        </>
      }
    >
      <label htmlFor="code-space-instruction" className="block font-medium text-ink-100">Your instructions</label>
      <p id="code-space-instruction-hint" className="mt-0.5 text-[13px] text-ink-400">Sent with every request in Code. For example, how you like code written.</p>
      <textarea
        id="code-space-instruction"
        aria-describedby="code-space-instruction-hint"
        value={codeSpaceInstruction}
        onChange={(event) => onInstructionChange(event.target.value)}
        rows={4}
        className="mb-5 mt-2 w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-ink-100"
      />
      <ModelRow />
    </Dialog>
  );
}
