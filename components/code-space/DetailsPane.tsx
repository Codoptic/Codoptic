'use client';

import { BookOpen, ChevronRight, CircleCheck, CircleDashed, CircleX, ExternalLink, FileDiff, Folder, GitBranch, GitPullRequest, GitPullRequestCreate, LoaderCircle, NotebookPen, Plug, RefreshCw, ShieldCheck, Trash2, Wrench, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { IconButton } from '@/components/ui';
import { fetchToolServers, type ToolServerList } from '@/lib/code-space/client/toolServersRequests';
import type { CodeSpaceProject, CodeSpaceUndo } from '@/lib/code-space/core';
import { UndoLine } from '@/components/ui/UndoLine';
import { forgetProjectMemory, undoProjectMemoryChange } from './memoryRequests';
import type { ProjectDetails, PullRequest } from '@/lib/code-space/runtime/projectDetails';
import { webAddress } from '@/lib/security/webAddress';

const SHOWN_SERVERS = 4;
const SERVER_WORD: Record<ToolServerList['servers'][number]['state'], string> = { connected: 'Connected', off: 'Off', needs_approval: 'Needs your approval', untrusted_folder: 'Folder not trusted', needs_sign_in: 'Sign in', failed: 'Not working', not_checked: 'Not checked' };

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-b border-ink-700 px-3 py-3 last:border-b-0">
      <div className="mb-1 flex min-h-8 items-center justify-between gap-2 pl-1">
        <h3 className="text-[13px] font-medium text-ink-400">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Row({ icon: Icon, label, value, onClick, tone = 'text-ink-400' }: { icon: LucideIcon; label: string; value?: ReactNode; onClick?: () => void; tone?: string }) {
  const inside = (
    <>
      <Icon size={16} strokeWidth={1.9} aria-hidden className={`shrink-0 ${tone}`} />
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink-200" title={label}>{label}</span>
      {value !== undefined && <span className="shrink-0 text-[13px] tabular-nums text-ink-400">{value}</span>}
      {onClick && <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-500" />}
    </>
  );
  return onClick ? <button type="button" onClick={onClick} className="ui-row flex min-h-9 w-full items-center gap-2 rounded-md px-1 text-left hover:bg-ink-800">{inside}</button> : <div className="flex min-h-9 items-center gap-2 px-1">{inside}</div>;
}

const CHECKS: Record<PullRequest['checks'], { icon: LucideIcon; tone: string; word: string } | null> = {
  passing: { icon: CircleCheck, tone: 'text-accent-cool', word: 'Checks pass' },
  failing: { icon: CircleX, tone: 'text-danger', word: 'Checks fail' },
  running: { icon: CircleDashed, tone: 'text-warn', word: 'Checks running' },
  none: null,
};
const PULL_WORD: Record<PullRequest['state'], string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

/** What the conversation works with: its folder and branch, the files that instruct the agent, its tool servers, and the way to a pull request. */
export function DetailsPane({ project, changeCount, busy, onShowChanges, onOpenFile, onOpenRules, onOpenServers, onAsk }: {
  project: CodeSpaceProject | null;
  changeCount: number;
  /** A run is working, so the details are read again as it goes. */
  busy: boolean;
  onShowChanges: () => void;
  onOpenFile: (path: string) => void;
  onOpenRules: () => void;
  onOpenServers: () => void;
  /** Puts a request in the message box for the person to send. */
  onAsk: (text: string) => void;
}) {
  const root = project?.rootPath;
  const [details, setDetails] = useState<ProjectDetails | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pull, setPull] = useState<PullRequest | null | undefined>(undefined);
  const [servers, setServers] = useState<ToolServerList['servers'] | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [memoryUndo, setMemoryUndo] = useState<CodeSpaceUndo | null>(null);
  const [memoryProblem, setMemoryProblem] = useState<string | null>(null);

  const look = useCallback(async () => {
    if (!root) return;
    const answer = await fetch(`/api/code-space/details?rootPath=${encodeURIComponent(root)}`).then(async (response) => ({ ok: response.ok, body: (await response.json()) as ProjectDetails & { error?: string } })).catch(() => null);
    if (answer?.ok) setDetails(answer.body);
    setProblem(answer?.ok ? null : (answer?.body.error ?? 'The project details could not be read.'));
  }, [root]);
  /** Forgets one memory for this project. The Undo it returns works for a few seconds, on the line under the list. */
  const forget = async (file: string) => {
    if (!root) return;
    setMemoryProblem(null);
    const answer = await forgetProjectMemory(root, file);
    if (!answer.ok) {
      setMemoryProblem(answer.error);
      return;
    }
    setMemoryUndo(answer.value.undo);
    void look();
  };
  /** Takes the forget back. A refused Undo returns its reason to the line; a taken-back one refreshes the list. */
  const takeBack = async (token: string): Promise<string | null> => {
    if (!root) return 'The project is not open.';
    const failure = await undoProjectMemoryChange(root, token);
    if (!failure) void look();
    return failure;
  };
  const lookFar = useCallback(async () => {
    if (!root) return;
    setPull(undefined);
    setServers(null);
    const [asked, listed] = await Promise.all([fetch(`/api/code-space/details?pull=1&rootPath=${encodeURIComponent(root)}`).then((response) => response.json() as Promise<{ pull?: PullRequest | null }>).catch(() => null), fetchToolServers(root)]);
    setPull(asked?.pull ?? null);
    setServers(listed.ok ? listed.value.servers : []);
    setServerProblem(listed.ok ? null : listed.error);
  }, [root]);

  useEffect(() => {
    setDetails(null);
    void look();
    void lookFar();
  }, [look, lookFar]);
  useEffect(() => {
    void look();
    if (!busy) return;
    const timer = setInterval(() => void look(), 10_000);
    return () => clearInterval(timer);
  }, [busy, changeCount, look]);

  if (!project || !root) return <p className="px-4 py-10 text-center text-[13px] text-ink-400">Open a project to see its details.</p>;
  const git = details?.git;
  const check = pull ? CHECKS[pull.checks] : null;
  const toSend = git ? git.files > 0 || (git.ahead ?? 0) > 0 || git.ahead === null : false;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {problem && <p role="alert" className="px-4 pt-3 text-[13px] text-danger">{problem}</p>}
      <Card title="Project" action={<IconButton icon={RefreshCw} label="Look again" size="sm" side="bottom" onClick={() => { void look(); void lookFar(); }} />}>
        <Row icon={Folder} tone="text-accent-warm" label={project.name} />
        <p className="truncate pb-1 pl-7 text-[13px] text-ink-400" title={root}>{root}</p>
        {git && <Row icon={GitBranch} tone="text-accent-cool" label={git.branch} value={git.ahead ? `${git.ahead} to push` : undefined} />}
        {details?.instructions.map((file) => <Row key={file} icon={BookOpen} label={file} value="Instructions" onClick={() => onOpenFile(file)} />)}
        {details?.notes.map((file) => {
          const name = file.slice('memories/'.length);
          return (
            <div key={file} className="flex min-w-0 items-center">
              <div className="min-w-0 flex-1">
                <Row icon={NotebookPen} label={name} value="Memory" onClick={() => onOpenFile(file)} />
              </div>
              <IconButton icon={Trash2} label={`Forget ${name}`} tip="Forget this memory" size="sm" onClick={() => void forget(file)} />
            </div>
          );
        })}
        {memoryProblem ? <p role="alert" className="px-1 text-[13px] text-warn">{memoryProblem}</p> : null}
        {memoryUndo ? <UndoLine key={memoryUndo.token} undo={memoryUndo} onUndo={takeBack} /> : null}
        {details && !details.instructions.length && <Row icon={BookOpen} label="No instructions yet" value="Write them" onClick={() => onAsk('Read this project and write an AGENTS.md for it: how to build, test and run it, how it is organised, and the conventions its code follows. Keep it under 80 lines.')} />}
        <Row icon={ShieldCheck} label="Permission rules" onClick={onOpenRules} />
      </Card>
      <Card title="Changes">
        {git ? (
          <>
            <Row icon={FileDiff} label={git.files ? `${git.files} file${git.files === 1 ? '' : 's'} not committed` : 'Everything is committed'} value={git.added || git.removed ? <><span className="text-accent-cool">+{git.added.toLocaleString()}</span> <span className="text-danger">−{git.removed.toLocaleString()}</span></> : undefined} onClick={changeCount ? onShowChanges : undefined} />
            {pull && (
              <a href={webAddress(pull.url) ?? undefined} target="_blank" rel="noreferrer" title={pull.title} className="ui-row flex min-h-9 items-center gap-2 rounded-md px-1 text-[13px] text-ink-200 hover:bg-ink-800">
                <GitPullRequest size={16} aria-hidden className="shrink-0 text-accent" />
                <span className="min-w-0 flex-1 truncate">#{pull.number} {pull.title}</span>
                {check && <check.icon size={16} role="img" aria-label={check.word} className={`shrink-0 ${check.tone}`} />}
                <span className="shrink-0 text-ink-400">{PULL_WORD[pull.state]}</span>
                <ExternalLink size={14} aria-hidden className="shrink-0 text-ink-500" />
              </a>
            )}
            {git.onGitHub && toSend && (pull === null || pull?.state === 'merged' || pull?.state === 'closed') && (
              <IconButton icon={GitPullRequestCreate} tone="go" className="mt-2" disabled={busy} label="Create a pull request" tip="Create a pull request" onClick={() => onAsk('Commit the changes that belong together with a clear message, push them on a branch of their own, and open a pull request that says what changed and how it was checked. Leave out files that are not part of this work.')} />
            )}
          </>
        ) : details ? <Row icon={GitBranch} label="Not a git repository" value="Start one" onClick={() => onAsk('Make this folder a git repository: add a .gitignore that fits the project, then commit what is here.')} /> : <Row icon={LoaderCircle} label="Looking…" />}
      </Card>
      <Card title="Tool servers" action={<IconButton icon={Wrench} label="Manage tool servers" size="sm" side="bottom" onClick={onOpenServers} />}>
        {servers === null && <Row icon={LoaderCircle} label="Looking…" />}
        {serverProblem && <p className="px-1 text-[13px] text-danger">{serverProblem}</p>}
        {servers?.slice(0, SHOWN_SERVERS).map((server) => (
          <Row key={`${server.scope}-${server.name}`} icon={Plug} tone={server.state === 'connected' ? 'text-accent-cool' : server.state === 'failed' ? 'text-danger' : server.state === 'off' ? 'text-ink-500' : 'text-warn'} label={server.name} value={server.state === 'connected' ? `${server.tools.length} tool${server.tools.length === 1 ? '' : 's'}` : SERVER_WORD[server.state]} onClick={server.state === 'connected' || server.state === 'off' ? undefined : onOpenServers} />
        ))}
        {servers && servers.length > SHOWN_SERVERS && <Row icon={Plug} label={`${servers.length - SHOWN_SERVERS} more`} onClick={onOpenServers} />}
        {servers?.length === 0 && !serverProblem && <Row icon={Plug} label="None yet" value="Add one" onClick={onOpenServers} />}
      </Card>
    </div>
  );
}
