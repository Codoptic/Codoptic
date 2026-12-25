'use client';

import { CopyPlus, Ellipsis, Eye, FilePen, Pencil, Save, Trash2 } from 'lucide-react';
import { IconButton, Menu } from '@/components/ui';
import type { CodeSpaceEditorTab } from '@/lib/code-space/core';

interface CodeSpaceTabActionsProps {
  activeTab: CodeSpaceEditorTab | null;
  onSave: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onTogglePreview: () => void;
}

/** What can be done with the open file: save and preview in reach, the rest in a menu. */
export function CodeSpaceTabActions({ activeTab, onSave, onRename, onDuplicate, onDelete, onTogglePreview }: CodeSpaceTabActionsProps) {
  if (!activeTab) return null;
  return (
    <div className="flex shrink-0 items-center px-1">
      {activeTab.language === 'markdown' && (
        <IconButton icon={activeTab.preview ? Pencil : Eye} label={activeTab.preview ? 'Edit the text' : 'Show it formatted'} tone={activeTab.preview ? 'change' : 'plain'} size="sm" onClick={onTogglePreview} />
      )}
      <IconButton icon={Save} label={activeTab.dirty ? 'Save' : 'Saved'} shortcut="⌘S" tone="good" size="sm" disabled={!activeTab.dirty} onClick={onSave} />
      <Menu
        label="File actions"
        width={180}
        items={[
          { id: 'rename', label: 'Rename', icon: FilePen, tone: 'change', onSelect: onRename },
          { id: 'duplicate', label: 'Duplicate', icon: CopyPlus, onSelect: onDuplicate },
          { id: 'delete', label: 'Delete', icon: Trash2, tone: 'stop', separated: true, onSelect: onDelete },
        ]}
        trigger={(menu) => <IconButton {...menu} icon={Ellipsis} label="More for this file" size="sm" />}
      />
    </div>
  );
}
