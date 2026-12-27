'use client';

import { Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { BranchChoice } from '@/lib/code-space/runtime/gitBranches';

/** Pushing the default branch asks first, here, in the page. */
export function PushDefaultConfirm({ branch, remote, onCancel, onConfirm }: { branch: string; remote: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog title={`Push ${branch}?`} description={`${branch} is the default branch. Pushing sends it to ${remote} for everyone who works on this project.`} onClose={onCancel} width={440} actions={<><Button className="min-h-11" onClick={onCancel}>Cancel</Button><Button tone="go" filled className="min-h-11" onClick={onConfirm}>Push {branch}</Button></>} />
  );
}

/** Discarding asks first. Codoptic keeps a copy, so Undo can put the work back. */
export function DiscardConfirm({ paths, onCancel, onConfirm }: { paths: string[]; onCancel: () => void; onConfirm: () => void }) {
  const title = paths.length === 1 ? `Discard changes to ${paths[0]}?` : `Discard changes to ${paths.length} files?`;
  return (
    <Dialog title={title} description="Codoptic keeps a copy first, so Undo puts it back. A new file is taken out of the folder." onClose={onCancel} width={440} actions={<><Button className="min-h-11" onClick={onCancel}>Cancel</Button><Button tone="stop" filled className="min-h-11" onClick={onConfirm}>Discard</Button></>} />
  );
}

const MARK: Record<string, string> = { current: 'in use', remote: 'on the remote only', elsewhere: 'open in another folder' };

/** Find a branch, switch to it, or make a new one from here. */
export function GitBranchSheet({ branches, live, busy, onSwitch, onClose }: { branches: BranchChoice[]; live: boolean; busy: boolean; onSwitch: (name: string, create: boolean) => Promise<boolean>; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [fresh, setFresh] = useState('');
  const found = branches.filter((branch) => branch.name.toLowerCase().includes(query.trim().toLowerCase()));
  const pick = async (branch: BranchChoice) => {
    if (branch.current) return;
    if (await onSwitch(branch.name, false)) onClose();
  };
  const make = async (event: FormEvent) => {
    event.preventDefault();
    if (!fresh.trim()) return;
    if (await onSwitch(fresh.trim(), true)) onClose();
  };
  return (
    <Dialog title="Branches" description="Switching keeps your changes if git can carry them over." onClose={onClose} width={480}>
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1 block text-sm text-ink-300">Find a branch</span>
          <span className="relative block">
            <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500" />
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} data-autofocus className="block min-h-11 w-full rounded-xl border border-ink-600 bg-ink-950 py-2 pl-9 pr-3 text-base text-ink-100 placeholder:text-ink-500" placeholder="Name of a branch" />
          </span>
        </label>
        {found.length ? (
          <ul className="max-h-[40dvh] divide-y divide-ink-700 overflow-y-auto rounded-xl border border-ink-700">
            {found.map((branch) => {
              const mark = branch.current ? MARK.current : branch.remote ? MARK.remote : branch.elsewhere ? MARK.elsewhere : '';
              return (
                <li key={`${branch.remote ?? 'local'}:${branch.name}`}>
                  <button type="button" aria-current={branch.current || undefined} disabled={!live || busy || branch.current || Boolean(branch.elsewhere)} onClick={() => void pick(branch)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left disabled:text-ink-400 enabled:active:bg-ink-850">
                    <span className="min-w-0 flex-1 truncate text-base text-ink-100">{branch.name}</span>
                    {mark && <span className="shrink-0 text-[13px] text-ink-400">{mark}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-ink-400">No branch has that name.</p>
        )}
        <form onSubmit={(event) => void make(event)} className="space-y-2">
          <label className="block">
            <span className="mb-1 block text-sm text-ink-300">New branch from here</span>
            <input value={fresh} onChange={(event) => setFresh(event.target.value)} className="block min-h-11 w-full rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-base text-ink-100 placeholder:text-ink-500" placeholder="feature/my-change" maxLength={200} />
          </label>
          <Button type="submit" className="min-h-11" disabled={!live || busy || !fresh.trim()}>Make branch</Button>
        </form>
      </div>
    </Dialog>
  );
}
