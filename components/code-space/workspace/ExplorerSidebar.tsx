'use client';

import type { Dispatch, SetStateAction } from 'react';
import { Box, ChevronDown, ChevronRight, File, Folder, FolderOpen, GitBranch, Pencil, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { isCodeSpaceHiddenPath, type CodeSpaceEditorTab, type CodeSpaceProject, type CodeSpaceTreeNode } from '@/lib/code-space/core';
import { fileIcon } from './fileIcon';

export interface ExplorerSidebarProps {
  leftWidth: number;
  projects: CodeSpaceProject[];
  activeProject: CodeSpaceProject | null;
  activeProjectId: string | null;
  setActiveProjectId: (id: string) => void;
  activeTab: CodeSpaceEditorTab | null;
  expanded: Record<string, boolean>;
  setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>;
  treeChildren: Record<string, CodeSpaceTreeNode[]>;
  loadingTree: Record<string, boolean>;
  loadTree: (project: CodeSpaceProject, folderPath?: string) => Promise<void>;
  openFile: (project: CodeSpaceProject, filePath: string) => Promise<void>;
  projectSearch: string;
  setProjectSearch: (value: string) => void;
  localPath: string;
  setLocalPath: (value: string) => void;
  repoUrl: string;
  setRepoUrl: (value: string) => void;
  revealHidden: boolean;
  setRevealHidden: (value: boolean) => void;
  createFile: () => void;
  createFolder: () => void;
  handleManualOpen: () => void;
  cloneGithubProject: () => Promise<void>;
  promptProjectRename: (project: CodeSpaceProject) => Promise<void>;
  setProjectToDelete: (project: CodeSpaceProject) => void;
}

export function ExplorerSidebar(props: ExplorerSidebarProps) {
  const {
    leftWidth,
    projects,
    activeProject,
    activeProjectId,
    setActiveProjectId,
    activeTab,
    expanded,
    setExpanded,
    treeChildren,
    loadingTree,
    loadTree,
    openFile,
    projectSearch,
    setProjectSearch,
    localPath,
    setLocalPath,
    repoUrl,
    setRepoUrl,
    revealHidden,
    setRevealHidden,
    createFile,
    createFolder,
    handleManualOpen,
    cloneGithubProject,
    promptProjectRename,
    setProjectToDelete,
  } = props;

  const renderTree = (project: CodeSpaceProject, folderPath = '', depth = 0) => {
    const key = `${project.id}:${folderPath}`;
    const nodes = treeChildren[key] ?? [];
    if (loadingTree[key]) {
      return <div className="px-3 py-1.5 text-[12px] text-ink-500">Loading folder…</div>;
    }
    return nodes
      .filter((node) => revealHidden || !isCodeSpaceHiddenPath(node.path, node.type === 'dir'))
      .filter((node) => !projectSearch || node.path.toLowerCase().includes(projectSearch.toLowerCase()))
      .map((node) => {
        const nodeKey = `${project.id}:${node.path}`;
        const isOpen = expanded[nodeKey];
        const isActive = activeTab?.projectId === project.id && activeTab.path === node.path;
        return (
          <div key={nodeKey}>
            <button
              type="button"
              aria-current={isActive ? 'true' : undefined}
              aria-expanded={node.type === 'dir' ? isOpen : undefined}
              data-code-space-project-id={project.id}
              onClick={() => {
                if (node.type === 'dir') {
                  setExpanded((current) => ({ ...current, [nodeKey]: !current[nodeKey] }));
                  if (!isOpen) void loadTree(project, node.path);
                } else {
                  void openFile(project, node.path);
                }
              }}
              className={`group flex h-6 w-full items-center gap-1 rounded-sm pr-2 text-left text-[12px] ${
                isActive ? 'bg-[#37373d] text-[#d4d4d4]' : 'text-[#b9b9b9] hover:bg-[#2a2d2e]'
              }`}
              style={{ paddingLeft: 8 + depth * 14 }}
              title={node.path}
            >
              {node.type === 'dir' ? (
                isOpen ? <ChevronDown size={13} className="text-ink-500" /> : <ChevronRight size={13} className="text-ink-500" />
              ) : (
                <span className="w-[13px]" />
              )}
              {node.type === 'dir' ? (
                isOpen ? <FolderOpen size={14} className="text-accent-warm" /> : <Folder size={14} className="text-accent-warm/80" />
              ) : (
                fileIcon(node.path)
              )}
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {node.hidden && <span className="rounded bg-ink-800 px-1 text-[9px] text-ink-500">hidden</span>}
            </button>
            {node.type === 'dir' && isOpen && renderTree(project, node.path, depth + 1)}
          </div>
        );
      });
  };

  return (
    <aside className="flex min-h-0 shrink-0 border-r border-accent/15 bg-ink-950" style={{ width: leftWidth }}>
      <div className="flex w-11 flex-col items-center gap-2 border-r border-accent/15 bg-black py-3">
        <button className="rounded-md bg-accent/15 p-2 text-accent" type="button" title="Explorer">
          <Folder size={17} />
        </button>
        <button className="rounded-md p-2 text-ink-400 hover:bg-accent/10 hover:text-ink-200" type="button" title="Search">
          <Search size={17} />
        </button>
        <button className="rounded-md p-2 text-ink-400 hover:bg-accent/10 hover:text-ink-200" type="button" title="Source Control">
          <GitBranch size={17} />
        </button>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 items-center justify-between border-b border-[#2a2a2a] px-3 text-[11px] font-semibold uppercase tracking-wider text-[#cccccc]">
          Explorer
          <div className="flex items-center gap-1">
            <button type="button" title="Create file" onClick={createFile} disabled={!activeProject} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e] disabled:opacity-40">
              <File size={13} />
            </button>
            <button type="button" title="Create folder" onClick={createFolder} disabled={!activeProject} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e] disabled:opacity-40">
              <Folder size={13} />
            </button>
            <button type="button" title="Refresh tree" onClick={() => activeProject && void loadTree(activeProject, '')} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]">
              <RefreshCw size={13} />
            </button>
            <button type="button" title="Collapse all" onClick={() => setExpanded({})} className="rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]">
              <X size={13} />
            </button>
          </div>
        </div>
        <div className="space-y-3 border-b border-[#2a2a2a] p-3">
          <input value={projectSearch} onChange={(e) => setProjectSearch(e.target.value)} placeholder="Search in project" className="h-8 w-full rounded border border-[#2a2a2a] bg-[#1e1e1e] px-2 text-[12px] outline-none focus:border-accent/70" />
          <div className="space-y-3">
            <div className="space-y-1 text-[11px] text-[#8b8b8b]">
              <div className="uppercase tracking-wider">Enter path manually</div>
              <input value={localPath} onChange={(e) => setLocalPath(e.target.value)} placeholder="/path/to/repo" className="h-8 w-full rounded border border-[#2a2a2a] bg-[#1e1e1e] px-2 font-mono text-[11px]" />
              <button type="button" onClick={() => void handleManualOpen()} className="w-full rounded border border-[#2a2a2a] bg-[#252526] px-2 py-1.5 text-[11px] hover:bg-[#2a2d2e]">Open Path</button>
            </div>
            <div className="space-y-1 text-[11px] text-[#8b8b8b]">
              <div className="uppercase tracking-wider">Clone GitHub</div>
              <input value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} placeholder="https://github.com/org/repo" className="h-8 w-full rounded border border-[#2a2a2a] bg-[#1e1e1e] px-2 font-mono text-[11px]" />
              <button type="button" onClick={() => void cloneGithubProject()} className="w-full rounded border border-accent/40 bg-accent/15 px-2 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent/25">Clone GitHub</button>
            </div>
          </div>
          <label className="flex items-center gap-2 text-[11px] text-[#8b8b8b]">
            <input type="checkbox" checked={revealHidden} onChange={(e) => setRevealHidden(e.target.checked)} />
            Reveal hidden/generated folders
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1">
          {projects.length === 0 ? (
            <div className="m-3 rounded border border-dashed border-[#37373d] p-4 text-[12px] text-[#8b8b8b]">
              Open a local path or clone GitHub to start.
            </div>
          ) : (
            projects.map((project) => {
              const isActiveProject = project.id === activeProjectId;
              const isOpen = expanded[project.id] ?? isActiveProject;
              return (
            <div key={project.id} className="mb-1">
              <div className="relative group">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => {
                    setActiveProjectId(project.id);
                    setExpanded((current) => ({ ...current, [project.id]: !isOpen }));
                  }}
                  className={`flex h-8 w-full items-center gap-1 rounded px-2 pr-16 text-left text-[12px] ${isActiveProject ? 'bg-[#37373d] text-[#d4d4d4]' : 'text-[#cccccc] hover:bg-[#2a2d2e]'}`}
                >
                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <Box size={14} className={project.sourceType === 'github' ? 'text-accent-cool' : 'text-accent-warm'} />
                  <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
                  <span className="rounded bg-[#252526] px-1.5 py-0.5 text-[9px] uppercase text-[#8b8b8b]">{project.sourceType}</span>
                </button>
                <div className="absolute right-1 top-1/2 flex -translate-y-1/2 gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 pointer-events-none">
                  <button
                    type="button"
                    title="Rename project"
                    onClick={(event) => {
                      event.stopPropagation();
                      void promptProjectRename(project);
                    }}
                    className="pointer-events-auto rounded p-1 text-[#8b8b8b] hover:bg-[#2a2d2e]"
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    title="Delete project"
                    onClick={(event) => {
                      event.stopPropagation();
                      setProjectToDelete(project);
                    }}
                    className="pointer-events-auto rounded p-1 text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {isOpen && (
                <>
                  <div className="ml-7 flex gap-2 py-1 text-[10px] text-[#8b8b8b]">
                    <span>{project.git?.branch ?? project.branch ?? 'no branch'}</span>
                    <span>{project.git?.changedFiles ?? 0} changed</span>
                  </div>
                  {renderTree(project)}
                </>
              )}
            </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
