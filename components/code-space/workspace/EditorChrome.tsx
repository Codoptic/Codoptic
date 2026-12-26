'use client';

import { X } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { CodeSpaceTabActions } from '@/components/code-space/CodeSpaceTabActions';
import { Tooltip } from '@/components/ui';
import type { CodeSpaceEditorTab } from '@/lib/code-space/core';
import { deleteCodeSpaceTab } from '@/lib/code-space/persistence';
import { basename } from './helpers';
import { fileIcon } from './fileIcon';
import type { CodeSpacePendingDiff } from '../diffHunks';

export function EditorTabStrip({
  tabs,
  setTabs,
  activeTab,
  activeTabId,
  setActiveTabId,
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
  onSave: () => void | Promise<void>;
  onRename: () => void | Promise<void>;
  onDuplicate: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  onTogglePreview: () => void;
}) {
  const close = (tab: CodeSpaceEditorTab) => {
    const at = tabs.findIndex((item) => item.id === tab.id);
    setTabs((current) => current.filter((item) => item.id !== tab.id));
    if (activeTabId === tab.id) setActiveTabId(tabs[at + 1]?.id ?? tabs[at - 1]?.id ?? null);
    void deleteCodeSpaceTab(tab.id);
  };
  return (
    <div className="flex h-10 shrink-0 items-center border-b border-ink-700 bg-ink-900">
      <div role="group" aria-label="Open files" className="flex h-full min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const active = activeTabId === tab.id;
          return (
            <div key={tab.id} className={`flex h-full max-w-56 shrink-0 items-center border-r border-ink-700 pl-3 pr-1 text-[13px] ${active ? 'bg-ink-950 text-ink-100' : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100'}`}>
              <button type="button" onClick={() => setActiveTabId(tab.id)} aria-current={active ? 'true' : undefined} title={tab.path} className="flex h-full min-w-0 items-center gap-2">
                {fileIcon(tab.path)}
                <span className="truncate">{basename(tab.path)}</span>
                {tab.dirty && <span role="img" aria-label="Not saved" className="h-2 w-2 shrink-0 rounded-full bg-accent-warm" />}
              </button>
              <Tooltip text="Close" side="bottom">
                <button type="button" aria-label={`Close ${basename(tab.path)}`} onClick={() => close(tab)} className="ui-target ml-1 flex h-7 w-7 items-center justify-center rounded-md text-ink-500 hover:bg-ink-700 hover:text-ink-100">
                  <X size={14} aria-hidden />
                </button>
              </Tooltip>
            </div>
          );
        })}
      </div>
      <CodeSpaceTabActions activeTab={activeTab} onSave={() => void onSave()} onRename={() => void onRename()} onDuplicate={() => void onDuplicate()} onDelete={() => void onDelete()} onTogglePreview={onTogglePreview} />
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
  <div className="flex h-7 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap border-b border-ink-700 bg-ink-900 px-3 text-[13px] text-ink-400">
    {breadcrumbs.length ? breadcrumbs.map((crumb, index) => (
      <span key={`${crumb}-${index}`} className={index === breadcrumbs.length - 1 ? 'text-ink-200' : ''}>
        {index > 0 && <span className="mx-1 text-ink-500">/</span>}
        {crumb}
      </span>
    )) : null}
    {activePendingDiff && activePendingDiffCounts ? (
      <span className="ml-auto inline-flex items-center gap-2 text-[13px]">
        <span className="text-accent-cool">+{activePendingDiffCounts.added}</span>
        <span className="text-danger">-{activePendingDiffCounts.removed}</span>
        <span className="rounded border border-ink-700 px-1.5 py-0.5 text-accent">
          {activePendingDiff.hunks.length === 1 ? '1 change' : `${activePendingDiff.hunks.length} changes`} to decide
        </span>
      </span>
    ) : null}
  </div>
  );
}
