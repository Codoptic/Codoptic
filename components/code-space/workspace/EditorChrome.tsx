'use client';

import { File, PanelLeft, PanelRight, X } from 'lucide-react';
import { CodeSpaceTabActions } from '@/components/code-space/CodeSpaceTabActions';
import type { CodeSpaceEditorTab } from '@/lib/code-space/core';
import { deleteCodeSpaceTab } from '@/lib/code-space/persistence';
import type { Dispatch, SetStateAction } from 'react';
import { basename } from './helpers';
import { fileIcon } from './fileIcon';
import type { CodeSpacePendingDiff } from '../diffHunks';

export function EditorTabStrip({
  tabs,
  setTabs,
  activeTab,
  activeTabId,
  setActiveTabId,
  setLeftVisible,
  setRightVisible,
  onSave,
  onRename,
  onDuplicate,
  onDelete,
  onTogglePreview,
}: {
  tabs: CodeSpaceEditorTab[];
  setTabs: Dispatch<SetStateAction<CodeSpaceEditorTab[]>>;
  activeTab: CodeSpaceEditorTab | null;
  activeTabId: string | null;
  setActiveTabId: Dispatch<SetStateAction<string | null>>;
  setLeftVisible: Dispatch<SetStateAction<boolean>>;
  setRightVisible: Dispatch<SetStateAction<boolean>>;
  onSave: () => void | Promise<void>;
  onRename: () => void | Promise<void>;
  onDuplicate: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  onTogglePreview: () => void;
}) {
  const saveActiveFile = onSave;
  const renameActiveFile = onRename;
  const duplicateActiveFile = onDuplicate;
  const deleteActiveFile = onDelete;
  const toggleActiveTabPreview = onTogglePreview;
  void File;
  return (
  <div className="flex h-[35px] items-center border-b border-[#2a2a2a] bg-[#1e1e1e]">
    <button type="button" onClick={() => setLeftVisible((value) => !value)} className="mx-1 rounded p-1.5 text-[#8b8b8b] hover:bg-[#2a2d2e]" title="Toggle explorer (Cmd/Ctrl+B)">
      <PanelLeft size={15} />
    </button>
    <div className="flex min-w-0 flex-1 overflow-x-auto">
      {tabs.map((tab) => (
        <button key={tab.id} type="button" onClick={() => setActiveTabId(tab.id)} className={`group flex h-[35px] max-w-52 items-center gap-2 border-r border-[#2a2a2a] px-3 text-[12px] ${activeTabId === tab.id ? 'bg-[#1e1e1e] text-[#d4d4d4]' : 'bg-[#181818] text-[#8b8b8b] hover:bg-[#2a2d2e]'}`}>
          {fileIcon(tab.path)}
          <span className="truncate">{basename(tab.path)}</span>
          {tab.dirty && <span className="h-2 w-2 rounded-full bg-accent" />}
          <span
            onClick={(event) => {
              event.stopPropagation();
              setTabs((current) => current.filter((item) => item.id !== tab.id));
              if (activeTabId === tab.id) setActiveTabId(null);
              void deleteCodeSpaceTab(tab.id);
            }}
            className="rounded p-0.5 opacity-0 hover:bg-[#37373d] group-hover:opacity-100"
          >
            <X size={12} />
          </span>
        </button>
      ))}
    </div>
    <CodeSpaceTabActions
      activeTab={activeTab}
      onSave={saveActiveFile}
      onRename={renameActiveFile}
      onDuplicate={duplicateActiveFile}
      onDelete={deleteActiveFile}
      onTogglePreview={toggleActiveTabPreview}
    />
    <button type="button" onClick={() => setRightVisible((value) => !value)} className="mx-1 rounded p-1.5 text-[#8b8b8b] hover:bg-[#2a2d2e]" title="Toggle agent (Cmd/Ctrl+I)">
      <PanelRight size={15} />
    </button>
  </div>
  );
}

export function EditorBreadcrumbs({
  breadcrumbs,
  activePendingDiff,
  activePendingDiffCounts,
}: {
  breadcrumbs: string[];
  activePendingDiff: CodeSpacePendingDiff | null;
  activePendingDiffCounts: { added: number; removed: number } | null;
}) {
  return (
  <div className="flex h-7 items-center gap-1 border-b border-[#2a2a2a] bg-[#181818] px-3 text-[11px] text-[#8b8b8b]">
    {breadcrumbs.length ? breadcrumbs.map((crumb, index) => (
      <span key={`${crumb}-${index}`} className={index === breadcrumbs.length - 1 ? 'text-[#cccccc]' : ''}>
        {index > 0 && <span className="mx-1 text-[#555]">/</span>}
        {crumb}
      </span>
    )) : <span>No file selected</span>}
    {activePendingDiff && activePendingDiffCounts ? (
      <span className="ml-auto inline-flex items-center gap-2 text-[10px]">
        <span className="text-[#3fb950]">+{activePendingDiffCounts.added}</span>
        <span className="text-[#f85149]">-{activePendingDiffCounts.removed}</span>
        <span className="rounded border border-[#30363d] px-1.5 py-0.5 uppercase tracking-wider text-[#79c0ff]">
          {activePendingDiff.hunks.length} patch{activePendingDiff.hunks.length === 1 ? '' : 'es'}
        </span>
      </span>
    ) : null}
  </div>
  );
}
