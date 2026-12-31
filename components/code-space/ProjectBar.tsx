'use client';

import { ChevronDown, CloudDownload, Folder, FolderInput, GitBranch, GitBranchPlus, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Menu, Switch, type MenuItem } from '@/components/ui';
import { fetchBranches, switchToBranch, type BranchChoice } from '@/lib/code-space/client/branchRequests';
import type { CodeSpaceProject } from '@/lib/code-space/core';

export interface ProjectBarProps {
  projects: CodeSpaceProject[];
  activeProject: CodeSpaceProject | null;
  onSelectProject: (projectId: string) => void;
  onOpenFolder: () => void;
  /** The files on disk are now those of another branch. */
  onBranchSwitched: () => void;
  /** A run is working in the open project, so its branch stays as it is. */
  locked: boolean;
  /** Whether the conversation's runs work in their own copy of the project. Not offered for a folder that is not a git repository. */
  /** `from` is the branch the own copy starts from when it is not the one the folder is on: the copy is stacked on it, and the folder does not move. */
  ownCopy?: { on: boolean; onChange: (on: boolean) => void; from?: string | null; onFromChange?: (name: string | null) => void };
}

const CHIP = 'ui-row inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-ink-300 hover:bg-ink-800 hover:text-ink-100 aria-expanded:bg-ink-800 aria-expanded:text-ink-100';

/** Under the message box: which folder the agent works in, and which branch. Each is a menu. */
export function ProjectBar({ projects, activeProject, onSelectProject, onOpenFolder, onBranchSwitched, locked, ownCopy }: ProjectBarProps) {
  const root = activeProject?.rootPath;
  const branch = activeProject?.git?.branch;
  const [branches, setBranches] = useState<{ root: string; list: BranchChoice[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setProblem(null), [root]);

  const load = async () => {
    if (!root) return;
    setProblem(null);
    const outcome = await fetchBranches(root);
    if (outcome.ok) setBranches({ root, list: outcome.branches ?? [] });
    else setProblem(outcome.error);
  };
  const go = async (name: string, create = false) => {
    if (!root || name === branch) return;
    setBusy(true);
    setProblem(null);
    const outcome = await switchToBranch(root, name, create);
    setBusy(false);
    if (!outcome.ok) return setProblem(outcome.error);
    setBranches({ root, list: outcome.branches ?? [] });
    onBranchSwitched();
  };

  const list = branches && branches.root === root ? branches.list : branch ? [{ name: branch, current: true }] : [];
  // With an own copy, a branch is what the copy starts from; the folder stays on its own branch. A branch that is only on the remote has no local copy to start from yet.
  const stackOn = ownCopy?.on && ownCopy.from ? ownCopy.from : null;
  const branchItems = list.map((item: BranchChoice): MenuItem => ({
    id: item.name,
    label: item.name,
    icon: item.remote ? CloudDownload : GitBranch,
    checked: item.name === (stackOn ?? branch),
    disabled: (locked && item.name !== branch) || Boolean(item.elsewhere) || Boolean(ownCopy?.on && item.remote),
    hint: item.elsewhere ? 'Open in another folder' : ownCopy?.on && item.remote ? 'Only on the remote. Switch to it first.' : item.remote ? `Only on ${item.remote} so far` : undefined,
    onSelect: () => {
      if (ownCopy?.on) ownCopy.onFromChange?.(item.name === branch ? null : item.name);
      else void go(item.name);
    },
  }));
  const changed = activeProject?.git?.changedFiles ?? 0;

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1">
        <Menu
          label="Project folder"
          side="top"
          align="start"
          width={320}
          search={projects.length > 6 ? 'Find a project' : undefined}
          items={[
            ...projects.map((project): MenuItem => ({ id: project.id, label: project.name, hint: project.rootPath, icon: Folder, checked: project.id === activeProject?.id, onSelect: () => onSelectProject(project.id) })),
            { id: 'open', label: 'Open another folder', icon: FolderInput, tone: 'go', separated: projects.length > 0, onSelect: onOpenFolder },
          ]}
          trigger={(props) => (
            <button {...props} type="button" aria-label={activeProject ? `Project folder: ${activeProject.name}. Switch` : 'Choose a project folder'} className={CHIP}>
              <Folder size={16} strokeWidth={1.9} aria-hidden className="shrink-0 text-accent-warm" />
              <span className="min-w-[6ch] truncate">{activeProject?.name ?? 'Choose a folder'}</span>
              <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-500 ui-fit-roomy" />
            </button>
          )}
        />
        {branch && (
          <Menu
            label="Branch"
            side="top"
            align="start"
            width={320}
            search="Find or name a branch"
            onOpen={() => void load()}
            items={branchItems}
            note={locked ? 'A run is working in this project. You can switch when it ends.' : undefined}
            footer={ownCopy ? (
              <>
                <Switch label="Work in its own copy" hint="Runs on a separate branch, so runs here do not share files." checked={ownCopy.on} disabled={locked} onChange={ownCopy.onChange} />
                {ownCopy.on && <p className="px-3 pb-2 text-[13px] leading-5 text-ink-400">{stackOn ? `The copy starts from ${stackOn}. Your folder stays on ${branch}.` : `Pick another branch to start the copy from it. Your folder stays on ${branch}.`}</p>}
              </>
            ) : undefined}
            offer={(typed) => (locked || list.some((item) => item.name === typed) ? null : { id: 'create', label: `New branch “${typed}”`, hint: `Starts from ${branch}`, icon: GitBranchPlus, tone: 'go', onSelect: () => void go(typed, true) })}
            trigger={(props) => (
              <button {...props} type="button" disabled={busy} aria-label={`Branch: ${ownCopy?.on ? (stackOn ? `its own copy, stacked on ${stackOn}` : `its own copy, from ${branch}`) : branch}${changed ? `, ${changed} ${changed === 1 ? 'file' : 'files'} changed` : ''}. Switch`} className={`${CHIP} min-w-[4.9rem] max-w-[min(11rem,28cqw)] shrink-0`}>
                {busy ? <LoaderCircle size={16} aria-hidden className="shrink-0 animate-spin" /> : <GitBranch size={16} strokeWidth={1.9} aria-hidden className="shrink-0 text-accent-cool" />}
                <span className="min-w-0 truncate">{ownCopy?.on ? (stackOn ? `Stacked on ${stackOn}` : 'Own copy') : branch}</span>
                {changed > 0 && <span className="shrink-0 tabular-nums text-ink-500 ui-fit-roomy">{changed} changed</span>}
                <ChevronDown size={14} aria-hidden className="shrink-0 text-ink-500 ui-fit-roomy" />
              </button>
            )}
          />
        )}
      </div>
      {problem && <p role="alert" className="px-2 pt-1 text-[13px] leading-[18px] text-danger">{problem}</p>}
    </div>
  );
}
