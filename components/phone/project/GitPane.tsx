'use client';

import { ArrowDown, ArrowUp, GitBranch, RotateCw, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import type { GitResult, GitView } from '@/lib/remote/projectGit';
import { Waiting } from '../parts';
import type { PaneProps } from './ProjectScreen';
import { GitBranchSheet, DiscardConfirm, PushDefaultConfirm } from './GitSheets';
import { GitChanges } from './GitChanges';
import { GitCommits } from './GitCommits';
import { GitPullCard } from './GitPullCard';
import { ConflictSheet } from './ConflictSheet';
import { MergeQueueList } from './MergeQueueList';
import { doGit, messageKey, readGit, ReadProblem } from './gitApi';

type Confirm = { kind: 'push' } | { kind: 'discard'; paths: string[] } | null;

function keptMessage(projectId: string): string {
  try {
    return sessionStorage.getItem(messageKey(projectId)) ?? '';
  } catch {
    return '';
  }
}

/** One project's git on the phone: branch, changes, a commit, push and pull, the pull request, and recent commits. */
export function GitPane({ project, live, onSaid }: PaneProps) {
  const [view, setView] = useState<GitView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stamp, setStamp] = useState(() => Date.now());
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState(() => keptMessage(project.id));
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [undo, setUndo] = useState<{ id: string } | null>(null);
  const [settling, setSettling] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await readGit(project.id));
      setProblem(null);
      setStamp(Date.now());
    } catch (error) {
      setProblem(error instanceof ReadProblem ? error.message : 'Git could not be read.');
    }
  }, [project.id]);

  useEffect(() => void load(), [load]);
  // Back on this page after another app or a lock: what the Mac has changed since is read again.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [load]);
  useEffect(() => {
    try {
      sessionStorage.setItem(messageKey(project.id), message);
    } catch {
      // Private browsing can refuse storage; the message then lasts only until the page is left.
    }
  }, [message, project.id]);

  const run = async (name: string, action: Record<string, unknown>): Promise<GitResult> => {
    setBusy(name);
    setFailure(null);
    setSaid(null);
    const result = await doGit(project.id, action);
    setBusy(null);
    if (result.ok) {
      onSaid(result);
    } else if (result.code !== 'confirm_default') setFailure(result.said);
    await load();
    return result;
  };

  if (!view && !problem) return <Waiting what="Git" onRetry={() => void load()} />;
  if (!view) {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-3 p-5 text-base text-danger">
        {problem}
        <IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Load Git again" onClick={() => void load()} />
      </p>
    );
  }
  if (view.repo === 'none') {
    return (
      <div className="space-y-4 p-5">
        <p className="text-base text-ink-200">This folder is not a git repository.</p>
        <Button tone="go" filled className="min-h-11" busy={busy === 'init'} disabled={!live || busy !== null} onClick={() => void run('init', { do: 'init' })}>Start git here</Button>
        {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
      </div>
    );
  }
  if (view.repo === 'nested') {
    return <p className="p-5 text-base text-ink-200">This folder is inside another git repository. Use that repository on your Mac.</p>;
  }

  const checked = view.files.filter((file) => !unchecked.has(file.path)).map((file) => file.path);
  const toggle = (path: string) => setUnchecked((now) => {
    const next = new Set(now);
    if (!next.delete(path)) next.add(path);
    return next;
  });
  const commit = async (andPush: boolean) => {
    const result = await run('commit', { do: 'commit', files: checked, message: message.trim() });
    if (!result.ok) return;
    setMessage('');
    if (andPush) {
      await pushNow();
    }
  };
  const pushNow = async (confirmDefault = false) => {
    setConfirm(null);
    const result = await run('push', confirmDefault ? { do: 'push', confirmDefault: true } : { do: 'push' });
    if (!result.ok && result.code === 'confirm_default') setConfirm({ kind: 'push' });
  };
  const suggest = async () => {
    setBusy('suggest');
    setFailure(null);
    const result = await doGit(project.id, { do: 'suggest_message', files: checked }, false);
    setBusy(null);
    if (result.ok && result.message) setMessage(result.message);
    else setFailure(result.ok ? 'No message was suggested. Write one instead.' : result.said);
  };
  const discard = async (paths: string[]) => {
    setConfirm(null);
    const result = await run('discard', { do: 'discard', files: paths });
    if (result.ok && result.undoId) setUndo({ id: result.undoId });
  };
  const putBack = async () => {
    if (!undo) return;
    const result = await run('undo', { do: 'undo_discard', undoId: undo.id });
    if (result.ok) setUndo(null);
  };

  const ahead = view.ahead;
  const behind = view.behind;
  const canChange = live && busy === null;
  const pushLabel = ahead ? `Push ${ahead}` : 'Push';
  const pullLabel = behind ? `Pull ${behind}` : 'Pull';
  const status = view.upstream
    ? ahead || behind ? [ahead ? `${ahead} to push` : '', behind ? `${behind} to pull` : ''].filter(Boolean).join(' · ') : 'Up to date with the remote'
    : view.hasRemote ? 'Not on the remote yet' : 'No remote yet';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-7 overflow-y-auto overscroll-contain p-5">
        <section aria-labelledby="git-branch" className="space-y-3">
          <h2 id="git-branch" className="sr-only">Branch and sync</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button icon={GitBranch} className="min-h-11 max-w-full" disabled={busy !== null && busy !== 'suggest'} onClick={() => setSheet(true)}>
              <span className="truncate">{view.branch ?? 'No branch (detached)'}</span>
            </Button>
            <span className="text-sm text-ink-400">{status}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button icon={ArrowDown} className="min-h-11" busy={busy === 'pull'} disabled={!canChange || !view.upstream} onClick={() => void run('pull', { do: 'pull' })}>{pullLabel}</Button>
            <Button icon={ArrowUp} className="min-h-11" busy={busy === 'push'} disabled={!canChange || !view.hasRemote || !view.branch} onClick={() => void pushNow()}>{pushLabel}</Button>
          </div>
          {view.operation && (
            <div className="flex flex-col gap-2">
              <p role="alert" className="text-base text-warn">A {view.operation} is unfinished in this project.</p>
              <Button className="min-h-11 w-full" onClick={() => setSettling(true)}>Settle the conflicts</Button>
            </div>
          )}
          <MergeQueueList projectId={project.id} />
          {settling && <ConflictSheet projectId={project.id} onClose={() => setSettling(false)} onDone={(said) => { setSettling(false); setSaid(said); void load(); }} />}
          {!view.hasRemote && <p className="text-sm text-ink-400">Add a remote on your Mac to push and pull.</p>}
        </section>

        <section aria-labelledby="git-changes" className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="git-changes" className="text-base font-semibold text-ink-100">Changed files</h2>
            {view.files.length > 0 && <span className="text-sm text-ink-400">{checked.length} of {view.files.length} chosen</span>}
          </div>
          <GitChanges projectId={project.id} files={view.files} unchecked={unchecked} live={live} busy={busy !== null} onToggle={toggle} onDiscard={(path) => setConfirm({ kind: 'discard', paths: [path] })} />
          {view.files.length > 1 && <IconButton icon={Trash2} tone="stop" className="!h-11 !w-11" label={`Discard all ${view.files.length} files`} tip="Discard every changed file" disabled={!canChange} onClick={() => setConfirm({ kind: 'discard', paths: view.files.map((file) => file.path) })} />}
        </section>

        {(undo || said || failure) && (
          <div className="space-y-2">
          {undo && (
            <p role="status" className="flex flex-wrap items-center gap-3 text-sm text-ink-200">
              Discarded.
              <IconButton icon={Undo2} tone="warn" className="!h-11 !w-11" label="Undo discard" tip="Put the discarded files back" disabled={!live || busy !== null} onClick={() => void putBack()} />
            </p>
          )}
          {said && <p role="status" className="text-sm text-accent-cool">{said}</p>}
          {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
          </div>
        )}
        {view.files.length > 0 && (
        <section aria-labelledby="git-commit" className="space-y-3">
          <h2 id="git-commit" className="text-base font-semibold text-ink-100">Commit</h2>
          <div className="relative">
            <label className="block">
              <span className="mb-1 block text-sm text-ink-300">Commit message</span>
              <textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={3} maxLength={2_000} placeholder="What changed and why" className="block w-full resize-y rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 pr-14 text-base leading-6 text-ink-100 placeholder:text-ink-500" />
            </label>
            <IconButton icon={Sparkles} label="Suggest a message" tip="Suggest a message from the changes" className="!absolute right-1 top-7 !h-11 !w-11" busy={busy === 'suggest'} disabled={!live || busy !== null || !checked.length} onClick={() => void suggest()} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button tone="go" filled className="min-h-11" busy={busy === 'commit'} disabled={!canChange || !checked.length || !message.trim() || view.operation === 'rebase'} onClick={() => void commit(false)}>
              {checked.length ? `Commit ${checked.length} ${checked.length === 1 ? 'file' : 'files'}` : 'Commit'}
            </Button>
            <Button className="min-h-11" disabled={!canChange || !checked.length || !message.trim() || !view.hasRemote || view.operation === 'rebase'} onClick={() => void commit(true)}>Commit and push</Button>
          </div>
        </section>
        )}

        {view.hasRemote && <GitPullCard projectId={project.id} live={live} stamp={stamp} adds={view.adds} run={run} />}

        <section aria-labelledby="git-recent" className="space-y-3">
          <h2 id="git-recent" className="text-base font-semibold text-ink-100">Recent commits</h2>
          <GitCommits projectId={project.id} commits={view.commits} />
        </section>
      </div>

      {sheet && (
        <GitBranchSheet
          branches={view.branches}
          live={live}
          busy={busy !== null}
          onClose={() => setSheet(false)}
          onSwitch={async (name, create) => (await run('switch', { do: 'switch', name, create })).ok}
        />
      )}
      {confirm?.kind === 'push' && <PushDefaultConfirm branch={view.branch ?? ''} remote={view.upstream?.split('/')[0] ?? 'origin'} onCancel={() => setConfirm(null)} onConfirm={() => void pushNow(true)} />}
      {confirm?.kind === 'discard' && <DiscardConfirm paths={confirm.paths} onCancel={() => setConfirm(null)} onConfirm={() => void discard(confirm.paths)} />}
    </div>
  );
}
