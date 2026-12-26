'use client';

import { ChevronRight, ChevronsDownUp, Ellipsis, Eye, EyeOff, FilePlus2, Folder, FolderOpen, FolderPlus, RefreshCw, Search } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { IconButton, Menu } from '@/components/ui';
import { isCodeSpaceHiddenPath, type CodeSpaceEditorTab, type CodeSpaceProject, type CodeSpaceTreeNode } from '@/lib/code-space/core';
import { fileIcon } from './workspace/fileIcon';

export interface FileTreeProps {
  project: CodeSpaceProject;
  activeTab: CodeSpaceEditorTab | null;
  expanded: Record<string, boolean>;
  setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>;
  treeChildren: Record<string, CodeSpaceTreeNode[]>;
  loadingTree: Record<string, boolean>;
  loadTree: (project: CodeSpaceProject, folderPath?: string) => Promise<void>;
  openFile: (project: CodeSpaceProject, filePath: string) => Promise<void>;
  /** Every file path in the project, so a search also finds files in folders that are still closed. */
  allPaths: readonly string[];
  revealHidden: boolean;
  setRevealHidden: (value: boolean) => void;
  createFile: () => void;
  createFolder: () => void;
}

const MOST_MATCHES = 200;

export function FileTree(props: FileTreeProps) {
  const { project, activeTab, expanded, setExpanded, treeChildren, loadingTree, loadTree, openFile, allPaths, revealHidden, setRevealHidden } = props;
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLowerCase();

  // A row's `title` is its path: the right-click menu (CodeSpaceWorkspaceEnhancements) reads which file it is from there.
  const row = 'ui-row flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[13px]';
  const look = (path: string) => (activeTab?.projectId === project.id && activeTab.path === path ? 'bg-accent/15 text-ink-100' : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100');

  const branch = (folder = '', depth = 0): React.ReactNode => {
    const key = `${project.id}:${folder}`;
    if (loadingTree[key]) return <p className="py-1 text-[13px] text-ink-400" style={{ paddingLeft: 12 + depth * 14 }}>Loading…</p>;
    // A folder that was opened but never loaded failed; say so next to it, where the person is looking.
    if (depth > 0 && treeChildren[key] === undefined) {
      return (
        <div className="flex flex-wrap items-center gap-x-3 py-1 text-[13px] text-danger" style={{ paddingLeft: 12 + depth * 14 }}>
          <span>Could not open this folder.</span>
          <button type="button" onClick={() => void loadTree(project, folder)} className="ui-row inline-flex items-center rounded-md px-1 text-ink-100 underline underline-offset-4 hover:bg-ink-800">Try again</button>
        </div>
      );
    }
    const nodes = (treeChildren[key] ?? []).filter((node) => revealHidden || !isCodeSpaceHiddenPath(node.path, node.type === 'dir'));
    if (!nodes.length && depth === 0) return <p className="px-3 py-4 text-[13px] text-ink-400">This folder is empty.</p>;
    return nodes.map((node) => {
      const nodeKey = `${project.id}:${node.path}`;
      const open = Boolean(expanded[nodeKey]);
      const isFolder = node.type === 'dir';
      return (
        <div key={nodeKey}>
          <button
            type="button"
            title={node.path}
            data-code-space-project-id={project.id}
            aria-current={activeTab?.path === node.path ? 'true' : undefined}
            aria-expanded={isFolder ? open : undefined}
            onClick={() => {
              if (!isFolder) {
                void openFile(project, node.path);
                return;
              }
              setExpanded((current) => ({ ...current, [nodeKey]: !current[nodeKey] }));
              if (!open) void loadTree(project, node.path);
            }}
            className={`${row} ${look(node.path)}`}
            style={{ paddingLeft: 6 + depth * 14 }}
          >
            <ChevronRight size={14} aria-hidden className={`shrink-0 text-ink-500 transition-transform duration-150 ${isFolder ? (open ? 'rotate-90' : '') : 'invisible'}`} />
            {isFolder ? open ? <FolderOpen size={16} aria-hidden className="shrink-0 text-accent-warm" /> : <Folder size={16} aria-hidden className="shrink-0 text-accent-warm" /> : fileIcon(node.path)}
            <span className={`min-w-0 flex-1 truncate ${isCodeSpaceHiddenPath(node.path, isFolder) ? 'text-ink-500' : ''}`}>{node.name}</span>
          </button>
          {isFolder && open && branch(node.path, depth + 1)}
        </div>
      );
    });
  };

  const matches = wanted ? allPaths.filter((path) => path.toLowerCase().includes(wanted)).slice(0, MOST_MATCHES) : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-ink-700 p-1.5">
        <label className="relative min-w-0 flex-1">
          <Search size={14} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-500" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Find a file" placeholder="Find a file" className="h-8 w-full rounded-md border border-ink-700 bg-ink-950 pl-8 pr-2 text-[13px] text-ink-100 placeholder:text-ink-500" />
        </label>
        <IconButton icon={FilePlus2} label="New file" tone="go" size="sm" onClick={props.createFile} />
        <Menu
          label="File tree actions"
          width={220}
          items={[
            { id: 'folder', label: 'New folder', icon: FolderPlus, tone: 'go', onSelect: props.createFolder },
            { id: 'refresh', label: 'Refresh', icon: RefreshCw, onSelect: () => void loadTree(project, '') },
            { id: 'collapse', label: 'Close all folders', icon: ChevronsDownUp, onSelect: () => setExpanded({}) },
            { id: 'hidden', label: revealHidden ? 'Hide generated files' : 'Show hidden files', icon: revealHidden ? EyeOff : Eye, separated: true, onSelect: () => setRevealHidden(!revealHidden) },
          ]}
          trigger={(menu) => <IconButton {...menu} icon={Ellipsis} label="More" size="sm" />}
        />
      </div>
      <nav aria-label={`Files in ${project.name}`} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {!wanted ? (
          branch()
        ) : matches.length ? (
          matches.map((path) => {
            const name = path.split('/').pop() ?? path;
            return (
              <button key={path} type="button" title={path} data-code-space-project-id={project.id} onClick={() => void openFile(project, path)} className={`${row} px-2 ${look(path)}`}>
                {fileIcon(path)}
                <span className="shrink-0">{name}</span>
                <span className="min-w-0 truncate text-ink-400">{path.slice(0, -name.length - 1)}</span>
              </button>
            );
          })
        ) : (
          <p className="px-2 py-4 text-[13px] text-ink-400">No file name matches “{search.trim()}”.</p>
        )}
      </nav>
    </div>
  );
}
