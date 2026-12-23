'use client';

import React, { useEffect, useMemo, useRef, useState, type FormEvent, type SetStateAction } from 'react';
import { Bot, Check, ChevronRight, Copy, Edit3, ExternalLink, FileCode2, Layers3, Loader2, Mic, Paperclip, Settings, Share2, Sparkles, Zap } from 'lucide-react';
import { addSessionTokens, estimateTokens } from '@/lib/code-space/tokenUsage';
import { TokenUsageSpinbar } from './TokenUsageSpinbar';
import type { CodeSpaceAgentSession, CodeSpaceMessage } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { getCodeSpaceExecutionPolicyMeta, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import { buildPlanImplementationPrompt, type CodeSpacePromptOptions } from '@/lib/code-space/planBuild';
import { AgentModeSelector } from './AgentModeSelector';
import { ExecutionPolicySelector } from './ExecutionPolicySelector';
import { ScaleProfileSelector } from './ScaleProfileSelector';
import { MissionBoard } from './MissionBoard';
import { RunHeader } from './RunHeader';
import { SessionListSection } from './SessionListSection';
import { FileMentionInput } from './FileMentionInput';
import { PlanClarificationPanel } from './PlanClarificationPanel';
import { ToolApprovalCard } from './ToolApprovalCard';
import { describeRunStatus, OFFLINE_RUNNING_TEXT } from './workspace/runStatus';
import { useOffline } from './workspace/useOffline';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { PlanLink } from './PlanLink';
import type { CodeSpacePendingDiff } from '@/components/code-space/diffHunks';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import type { FileMentionIndex } from '@/lib/code-space/mentions/index';
import { buildMentionIndex } from '@/lib/code-space/mentions/index';
import type { MentionIndexStatus } from '@/lib/code-space/mentions/useMentionIndex';
import type { SelectedMention } from '@/lib/code-space/mentions/types';
import { MentionChip } from './mentions/MentionChip';
import { buildAgentTimeline, type AgentTimelineItem } from './agentTimeline';
import { sanitizeAgentDisplayText } from '@/lib/code-space/agent/displaySanitizer';
import { isRunLimitMessage } from '@/lib/code-space/runLimitMessage';
import { ActiveRunsNotice } from './ActiveRunsNotice';
import { PendingSkills } from './PendingSkills';
import { QueuedMessages } from './QueuedMessages';
import { CollapsibleSection } from './CollapsibleSection';
import { PermissionRulesPanel } from './PermissionRulesPanel';
import { SlashCommandPicker } from './SlashCommandPicker';
import { fetchCommands, type SlashCommand } from '@/lib/code-space/client/commandRequests';
import { filterCommands, slashQuery } from '@/lib/code-space/client/slashPicker';
import Link from 'next/link';
import { useDiagramStore } from '@/lib/state/store';
import { parseReviewCommand, type ReviewRequest } from '@/lib/code-space/client/reviewCommand';
import { startReview } from '@/components/runs/runsApi';
import { getApiKey } from './workspace/helpers';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';

/** Built in, so it is offered in every project. The server reads it from the message (goalStore.ts). */
const GOAL_COMMAND: SlashCommand = { name: 'goal', description: 'Keep working until a separate check says this is true', argumentHint: '<finish condition>', origin: 'skill' };

const REVIEW_COMMAND: SlashCommand = { name: 'review', description: 'Reviewers check a change, then a checker rules on each finding', argumentHint: '[branch or #PR]', origin: 'skill' };

export type RuntimeScaleProfile = 'standard' | 'deep' | 'massive' | 'full_access_local';

interface AgentPanelProps {
  session: CodeSpaceAgentSession | null;
  /** Tool calls parked for a human decision in the active run. */
  pendingApprovals?: PendingToolApproval[];
  onApprovalResolved?: (toolCallId: string) => void;
  sessions: CodeSpaceAgentSession[];
  projectKnowledgeGraph?: CodeSpaceAgentSession['knowledgeGraph'] | null;
  activeProjectName?: string;
  isRunning: boolean;
  toolBudget: number;
  pendingDiffs: CodeSpacePendingDiff[];
  appliedDiffs: Array<{
    filePath: string;
    beforeContent: string;
    afterContent: string;
    deleted?: boolean;
    acceptedAt: number;
  }>;
  providerSummary: string;
  agentMode: CodeSpaceAgentMode;
  executionPolicy: CodeSpaceExecutionPolicy;
  scaleProfile?: RuntimeScaleProfile;
  onOpenModelConfig: () => void;
  onGenerateDiagram: () => void;
  onOpenAppPlanner: () => void;
  onAgentModeChange: (mode: CodeSpaceAgentMode) => void;
  onExecutionPolicyChange: (policy: CodeSpaceExecutionPolicy) => void;
  onScaleProfileChange?: (profile: RuntimeScaleProfile) => void;
  canGenerateDiagram: boolean;
  onSelectSession: (sessionId: string | null) => void;
  onRenameSession: (session: CodeSpaceAgentSession) => void;
  onDeleteSession: (session: CodeSpaceAgentSession) => void;
  onSubmitPrompt: (prompt: string, attachments?: SelectedMention[], options?: CodeSpacePromptOptions) => void;
  /** Resolves with ok=false when the server rejected the message, so the draft can be restored. */
  onSteer?: (prompt: string, mode?: 'queue' | 'steer' | 'interrupt') => Promise<{ ok: boolean; error?: string; waitingForApproval?: boolean } | void> | void;
  /** Edit or remove a message that was queued during the run, before the agent reads it. */
  onEditQueued?: (messageId: string, text: string) => Promise<{ ok: boolean; error?: string; gone?: boolean }>;
  onRemoveQueued?: (messageId: string) => Promise<{ ok: boolean; error?: string; gone?: boolean }>;
  /** Set while the event stream is being re-established after a drop. */
  reconnecting?: { attempt: number; max: number } | null;
  /** The page reloaded mid-run and re-attached to the server-side run. */
  reattached?: boolean;
  onClarifyingAnswersChange?: React.Dispatch<SetStateAction<Record<string, string[]>>>;
  onEditPrompt: (messageId: string) => void;
  onCancelRun: () => void;
  /** Try again after the connection to a still-running task was lost. */
  onReconnect?: () => void;
  onAcceptDiff: (diffId: string) => void;
  onRejectDiff: (diffId: string) => void;
  onOpenDiffFile?: (filePath: string) => void;
  onOpenPlanFile?: (filePath: string) => void;
  onOpenKnowledgeGraph?: () => void;
  onBuildFromPlan?: (filePath: string) => void;
  draftPrompt?: string;
  draftPromptVersion?: number;
  mentionIndex?: FileMentionIndex;
  indexStatus?: MentionIndexStatus;
  indexError?: string;
  openFiles?: ReadonlyArray<string>;
  recentFiles?: ReadonlyArray<string>;
  currentEditorFilePath?: string;
  filePaths?: string[];
  /** The open project's root, used to load its custom slash commands for the picker. */
  projectRootPath?: string;
}

function renderMessageText(message: CodeSpaceMessage) {
  const content = message.content.trim() || ' ';
  if (message.role !== 'assistant') return content;
  const sanitized = sanitizeAgentDisplayText(content);

  const legacyDummyResponse =
    /I looked through the relevant project files[\s\S]*Reviewed \d+ files?[\s\S]*Validation available:/i.test(content) ||
    /Reviewed \d+ files? in [\s\S]*Validation available:/i.test(content);

  if (legacyDummyResponse) {
    return 'I gathered project context, but that older run did not produce a direct answer. Send the task again to use the improved Ask/Plan workflow.';
  }

  const looksLikeInternalWorkflow =
    content.includes('Visible workflow:') ||
    content.includes('Repository map:') ||
    content.includes('Dependency trace:') ||
    content.includes('Code mode now performs deep workflow analysis');

  if (!looksLikeInternalWorkflow) return sanitized || content;

  const appliedIndex = content.indexOf('Applied changes:');
  if (appliedIndex >= 0) return sanitizeAgentDisplayText(content.slice(appliedIndex).trim()) || content.slice(appliedIndex).trim();

  return 'I reviewed the project context. No code changes were applied in this run.';
}

function flattenNodeText(children: React.ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(flattenNodeText).join('');
  if (children && typeof children === 'object' && 'props' in children) {
    return flattenNodeText((children as { props: { children?: React.ReactNode } }).props.children);
  }
  return '';
}

function mentionFromLink(children: React.ReactNode, href: string): SelectedMention | null {
  const label = flattenNodeText(children).trim();
  const normalizedHref = href.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalizedHref || normalizedHref.startsWith('#')) return null;
  if (/^[a-z][a-z0-9+.-]*:/.test(normalizedHref) || normalizedHref.startsWith('//')) return null;
  if (!label) return null;
  const type = label.endsWith('/') || href.trim().endsWith('/') ? 'folder' : 'file';
  const basename = type === 'folder' ? label.replace(/\/+$/, '') : label;
  return {
    id: `mention:chat:${normalizedHref}`,
    type,
    basename: type === 'folder' ? basename.split('/').pop() ?? basename : basename,
    displayName: type === 'folder' ? (label.endsWith('/') ? label : `${label}/`) : label,
    relativePath: normalizedHref,
  };
}

function renderMessageLink(children: React.ReactNode, href = '') {
  const mention = mentionFromLink(children, href);
  if (mention) return <MentionChip mention={mention} />;

  const isExternal = /^[a-z][a-z0-9+.-]*:/.test(href) || href.startsWith('//');
  return (
    <a
      className="inline-flex min-w-0 items-center gap-1 break-all text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent"
      href={href}
      rel={isExternal ? 'noreferrer' : undefined}
      target={isExternal ? '_blank' : undefined}
      title={flattenNodeText(children)}
    >
      {children}
      {isExternal && <ExternalLink size={12} className="opacity-70" />}
    </a>
  );
}

const COMPACT_MARKDOWN_COMPONENTS = {
  h1: ({ children }: { children?: React.ReactNode }) => (
    <h1 className="mb-2 mt-1 text-[15px] font-semibold leading-6 text-inherit">{children}</h1>
  ),
  h2: ({ children }: { children?: React.ReactNode }) => (
    <h2 className="mb-1 mt-1.5 text-[14px] font-semibold leading-6 text-inherit">{children}</h2>
  ),
  h3: ({ children }: { children?: React.ReactNode }) => (
    <h3 className="mb-0.5 mt-1.5 text-[13px] font-semibold leading-5 text-inherit">{children}</h3>
  ),
  h4: ({ children }: { children?: React.ReactNode }) => (
    <h4 className="mb-0.5 mt-1 text-[12px] font-medium leading-5 text-inherit">{children}</h4>
  ),
  p: ({ children }: { children?: React.ReactNode }) => (
    <p className="my-0 break-words leading-5 text-inherit">{children}</p>
  ),
  ul: ({ children }: { children?: React.ReactNode }) => (
    <ul className="my-0.5 list-disc space-y-0 pl-4 text-inherit">{children}</ul>
  ),
  ol: ({ children }: { children?: React.ReactNode }) => (
    <ol className="my-0.5 list-decimal space-y-0 pl-4 text-inherit">{children}</ol>
  ),
  li: ({ children }: { children?: React.ReactNode }) => <li className="pl-1 leading-5 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 [&>p]:my-0">{children}</li>,
  pre: ({ children }: { children?: React.ReactNode }) => (
    <pre className="my-2 max-h-40 max-w-full overflow-auto rounded-md border border-[#30363d] bg-[#0b1017] p-2 font-mono text-[11px] leading-5 text-[#c9d1d9]">
      {children}
    </pre>
  ),
  code: ({ children }: { children?: React.ReactNode }) => (
    <code className="break-all rounded border border-[#30363d] bg-[#0b1017] px-1 py-0.5 font-mono text-[0.92em] text-[#9ecbff]">
      {children}
    </code>
  ),
};

function renderDiff(diff: string) {
  return diff.split('\n').map((line, index) => {
    let className = 'text-[#c9d1d9]';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      className = 'bg-[#12261b] text-[#3fb950]';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      className = 'bg-[#2d1517] text-[#f85149]';
    } else if (line.startsWith('@@')) {
      className = 'text-[#79c0ff]';
    }

    return (
      <div key={`${index}:${line.slice(0, 12)}`} className={`whitespace-pre-wrap break-all px-1 ${className}`}>
        {line || ' '}
      </div>
    );
  });
}

function getWorkingLabel(mode: CodeSpaceAgentMode) {
  if (mode === 'plan') return 'Gathering context and preparing the plan workflow…';
  if (mode === 'ask') return 'Reading project context…';
  return 'Working on the implementation…';
}

function formatPhaseLabel(phase?: string) {
  if (!phase) return 'Idle';
  const labels: Record<string, string> = {
    diff_review_emitted: 'Review emitted',
    awaiting_diff_confirmation: 'Awaiting validation confirmation',
    validating: 'Validating',
    repairing: 'Repairing',
    verified: 'Verified',
    needs_review: 'Needs review',
    cancelled: 'Cancelled',
    interrupted: 'Interrupted',
  };
  if (labels[phase]) return labels[phase];
  return phase.replace(/_/g, ' ');
}

function modeContract(mode: CodeSpaceAgentMode) {
  if (mode === 'ask') return 'Read-only answers from repository evidence';
  if (mode === 'plan') return 'Writes an executable plan artifact';
  return 'Reviewable patches with validation gates';
}

function mentionForPath(filePath: string): SelectedMention {
  const normalizedPath = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const basename = normalizedPath.split('/').filter(Boolean).pop() ?? normalizedPath;
  return {
    id: `mention:exploration:${normalizedPath}`,
    type: normalizedPath.endsWith('/') ? 'folder' : 'file',
    basename,
    displayName: normalizedPath,
    relativePath: normalizedPath,
  };
}

/** Consecutive tool calls as one line ("Read 3 files, ran 1 command"); expands to each call and its output. */
function ToolGroup({
  item,
  onOpenFile,
}: {
  item: Extract<AgentTimelineItem, { kind: 'tool_group' }>;
  onOpenFile?: (filePath: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [openCall, setOpenCall] = useState<string | null>(null);
  const tone = item.failed ? 'text-[#c9a46a]' : 'text-[#8e8e93]';
  return (
    <div className={`min-w-0 max-w-full font-sans text-[12px] font-medium leading-5 ${tone}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-[#161b22] hover:text-[#d6d6d6]"
      >
        {item.running ? (
          <Loader2 size={11} className="shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <ChevronRight size={11} aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        )}
        <span className="truncate">{item.text}</span>
        {item.failed ? <span className="shrink-0 text-[10px] text-[#c9a46a]">· {item.failed} failed</span> : null}
      </button>
      {open ? (
        <ul className="mt-1 space-y-0.5 border-l border-[#242424] pl-3 text-[11.5px] font-normal">
          {item.calls.map((call) => {
            const expanded = openCall === call.id;
            const statusTone = call.status === 'error' ? 'text-[#f85149]' : call.status === 'success' ? 'text-[#8e8e93]' : 'text-[#58a6ff]';
            return (
              <li key={call.id} className="min-w-0">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpenCall(expanded ? null : call.id)}
                    disabled={!call.detail}
                    className={`min-w-0 truncate rounded px-1 text-left hover:bg-[#161b22] hover:text-[#d6d6d6] disabled:hover:bg-transparent ${statusTone}`}
                    title={call.label}
                  >
                    {call.label}
                  </button>
                  {call.filePath && onOpenFile ? (
                    <button
                      type="button"
                      onClick={() => onOpenFile(call.filePath!)}
                      className="shrink-0 rounded p-0.5 text-[#6e7681] hover:bg-[#161b22] hover:text-[#d6d6d6]"
                      aria-label={`Open ${call.filePath}`}
                      title={`Open ${call.filePath}`}
                    >
                      <ExternalLink size={10} />
                    </button>
                  ) : null}
                </div>
                {expanded && call.detail ? (
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-[#242424] bg-[#0b1017] px-2 py-1.5 font-mono text-[10.5px] leading-4 text-[#c9d1d9]">
                    {call.detail}
                  </pre>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** Runtime plumbing (set-up steps, progress, provider retries), collapsed out of the conversation. */
function RunDetails({ item }: { item: Extract<AgentTimelineItem, { kind: 'run_details' }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0 max-w-full font-sans text-[11px] leading-5 text-[#6e7681]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-[#161b22] hover:text-[#8e8e93]"
      >
        <ChevronRight size={10} aria-hidden="true" className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        Run details ({item.lines.length})
      </button>
      {open ? (
        <ol className="mt-1 max-h-60 space-y-0.5 overflow-auto border-l border-[#242424] pl-3">
          {item.lines.map((line) => (
            <li key={line.id} className={`break-words ${line.status === 'error' ? 'text-[#f85149]' : line.status === 'warning' ? 'text-[#c9a46a]' : ''}`}>
              {line.text}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function AgentPanel({
  session,
  pendingApprovals = [],
  onApprovalResolved,
  sessions,
  projectKnowledgeGraph,
  activeProjectName,
  isRunning,
  pendingDiffs,
  appliedDiffs,
  providerSummary,
  agentMode,
  executionPolicy,
  scaleProfile = 'deep',
  onOpenModelConfig,
  onGenerateDiagram,
  onOpenAppPlanner,
  onAgentModeChange,
  onExecutionPolicyChange,
  onScaleProfileChange = () => undefined,
  canGenerateDiagram,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onSubmitPrompt,
  onSteer,
  onEditQueued,
  onRemoveQueued,
  reconnecting = null,
  reattached = false,
  onClarifyingAnswersChange,
  onEditPrompt,
  onCancelRun,
  onReconnect,
  onAcceptDiff,
  onRejectDiff,
  onOpenDiffFile,
  onOpenPlanFile,
  onOpenKnowledgeGraph,
  onBuildFromPlan,
  draftPrompt,
  draftPromptVersion = 0,
  mentionIndex,
  indexStatus = 'ready',
  indexError,
  openFiles,
  recentFiles,
  currentEditorFilePath,
  filePaths = [],
  projectRootPath,
}: AgentPanelProps) {
  const [prompt, setPrompt] = useState('');
  const [promptMentions, setPromptMentions] = useState<SelectedMention[]>([]);
  const [reviewNotice, setReviewNotice] = useState<{ text: string; done?: boolean } | null>(null);
  const [slashCatalog, setSlashCatalog] = useState<{ rootPath: string; commands: SlashCommand[] } | null>(null);
  const [dismissedSlashPrompt, setDismissedSlashPrompt] = useState<string | null>(null);
  const slashRootRequested = useRef<string | null>(null);
  const slashText = slashQuery(prompt);
  const slashCommands = slashCatalog && slashCatalog.rootPath === projectRootPath ? slashCatalog.commands : [];
  // Shown once the list has loaded: with matches, or (for a bare "/") to say there are none and why.
  const slashLoaded = slashCatalog !== null && slashCatalog.rootPath === projectRootPath;
  const showSlashPicker =
    slashText !== null && dismissedSlashPrompt !== prompt && slashLoaded && (filterCommands(slashCommands, slashText).length > 0 || slashText === '');

  // Load the project's commands once per root, the first time a slash starts the prompt.
  useEffect(() => {
    if (!projectRootPath || !prompt.startsWith('/')) return;
    if (slashRootRequested.current === projectRootPath) return;
    slashRootRequested.current = projectRootPath;
    void fetchCommands(projectRootPath).then((outcome) => {
      if (outcome.ok) setSlashCatalog({ rootPath: projectRootPath, commands: [GOAL_COMMAND, REVIEW_COMMAND, ...outcome.commands.filter((command) => command.name !== GOAL_COMMAND.name && command.name !== REVIEW_COMMAND.name)] });
    });
  }, [prompt, projectRootPath]);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const offline = useOffline();
  const [steerError, setSteerError] = useState<string | null>(null);
  // The run read nothing yet because it waits at an approval card; say so until the card is answered or the run ends.
  const [steerWaiting, setSteerWaiting] = useState(false);
  const approvalCount = pendingApprovals.length;
  const previousApprovalCount = useRef(approvalCount);
  useEffect(() => {
    if (previousApprovalCount.current > 0 && approvalCount === 0) setSteerWaiting(false);
    previousApprovalCount.current = approvalCount;
  }, [approvalCount]);
  useEffect(() => {
    if (!isRunning) setSteerWaiting(false);
  }, [isRunning]);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const prevMessageCountRef = useRef(0);
  const prevSessionIdRef = useRef<string | null>(null);

  const effectiveIndex = useMemo<FileMentionIndex>(() => {
    if (mentionIndex) return mentionIndex;
    return buildMentionIndex(filePaths);
  }, [mentionIndex, filePaths]);
  const executionPolicyMeta = getCodeSpaceExecutionPolicyMeta(executionPolicy);

  const visiblePlanBuildStatus = session?.planMarkdown?.buildStatus ?? 'available';
  const hasClarifyingQuestions = (session?.clarifyingQuestions?.length ?? 0) > 0;
  const visibleKnowledgeGraph = projectKnowledgeGraph ?? session?.knowledgeGraph ?? null;
  const latestSystemMessage = [...(session?.messages ?? [])].reverse().find((message) => message.role === 'system');
  // System notices are stored as "⚠ <text>"; the newest one decides whether the run-limit notice is still relevant.
  const showRunLimitNotice = latestSystemMessage ? isRunLimitMessage(latestSystemMessage.content.replace(/^⚠\s*/, '')) : false;
  const agentTimeline = useMemo(
    () => buildAgentTimeline({ session, pendingDiffs, appliedDiffs }),
    [appliedDiffs, pendingDiffs, session],
  );

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [agentTimeline.length, isRunning, session?.planMarkdown?.filePath]);

  useEffect(() => {
    if (draftPrompt == null) return;
    setPrompt(draftPrompt);
    setPromptMentions([]);
  }, [draftPrompt, draftPromptVersion]);

  // Estimate token usage from new messages and record to the usage tracker
  useEffect(() => {
    const sessionId = session?.id ?? null;
    const messages = session?.messages ?? [];

    if (sessionId !== prevSessionIdRef.current) {
      prevSessionIdRef.current = sessionId;
      prevMessageCountRef.current = 0;
    }

    const prevCount = prevMessageCountRef.current;
    if (messages.length <= prevCount) return;

    const newMessages = messages.slice(prevCount);
    const combined = newMessages.map((m) => m.content).join('');
    const estimated = estimateTokens(combined);
    if (estimated > 0) {
      const providerId = providerSummary.split('/')[0] ?? 'unknown';
      addSessionTokens(estimated, providerId);
    }
    prevMessageCountRef.current = messages.length;
  }, [session?.messages, session?.id, providerSummary]);

  // Clear the composer straight away (feels instant) but put the draft back if the server refuses
  // the steer, so a failed send never silently loses what the user typed.
  const sendSteer = (value: string, mentions: SelectedMention[], mode: 'queue' | 'steer' = 'queue') => {
    if (!onSteer) return;
    setSteerError(null);
    setSteerWaiting(false);
    setPrompt('');
    setPromptMentions([]);
    void Promise.resolve(onSteer(value, mode))
      .then((outcome) => {
        if (outcome && !outcome.ok) throw new Error(outcome.error || 'The run did not accept the message.');
        if (outcome?.waitingForApproval) setSteerWaiting(true);
      })
      .catch((err) => {
        setPrompt((current) => (current ? current : value));
        setPromptMentions((current) => (current.length ? current : mentions));
        setSteerError(err instanceof Error ? err.message : String(err));
      });
  };

  // A review runs beside the conversation, so it can start while the agent is working.
  const runReview = async (source: ReviewRequest, root: string) => {
    setPrompt('');
    setPromptMentions([]);
    setReviewNotice({ text: 'Starting the review…' });
    const { provider } = useDiagramStore.getState();
    const started = await startReview({
      projectRoot: root,
      projectName: root.split('/').filter(Boolean).pop() ?? root,
      source,
      model: {
        providerId: provider.provider,
        model: provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider),
        apiKey: provider.apiKey || getApiKey(provider.provider) || undefined,
        endpoint: provider.endpoint?.trim() || undefined,
      },
    });
    setReviewNotice(started.ok ? { text: 'The review is running.', done: true } : { text: started.error });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const value = prompt.trim();
    if (!value) return;
    const review = parseReviewCommand(value);
    if (review && projectRootPath) {
      void runReview(review, projectRootPath);
      return;
    }
    if (isRunning && onSteer) {
      sendSteer(value, promptMentions);
      return;
    }
    if (isRunning) return;
    onSubmitPrompt(value, promptMentions);
    setPrompt('');
    setPromptMentions([]);
  };

  const handleOpenPlanFile = (filePath: string) => {
    if (onOpenPlanFile) {
      onOpenPlanFile(filePath);
      return;
    }
    window.dispatchEvent(new CustomEvent('code-space:open-plan-file', { detail: { filePath } }));
  };

  const handleBuildFromPlan = (filePath: string) => {
    if (onBuildFromPlan) {
      onBuildFromPlan(filePath);
      return;
    }
    onAgentModeChange('code');
    // Motivation vs Logic: hide the detailed build instructions from the user, but still inject them into the
    // agent payload so the implementation run respects the plan guidance.
    const planPrompt = buildPlanImplementationPrompt(filePath);
    const visiblePrompt = `Build from the approved plan at ${filePath}.`;
    onSubmitPrompt(visiblePrompt, [], {
      modeOverride: 'code',
      buildPlanPath: filePath,
      agentPrompt: planPrompt,
    });
  };

  const handleCopyPrompt = async (message: CodeSpaceMessage) => {
    const text = renderMessageText(message);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessageId(message.id);
      window.setTimeout(() => setCopiedMessageId((current) => (current === message.id ? null : current)), 1400);
    } catch {
      setCopiedMessageId(null);
    }
  };

  const renderTimelineItem = (item: AgentTimelineItem) => {
    if (item.kind === 'user_prompt') {
      const syntheticMessage: CodeSpaceMessage = {
        id: item.messageId,
        role: 'user',
        content: item.content,
        createdAt: item.createdAt,
      };
      return (
        <div key={item.id} className="group">
          <div className="relative max-h-36 min-w-0 max-w-full overflow-hidden break-words rounded-2xl border border-[#343434] bg-[#1b1b1d] px-3 py-2.5 font-sans text-[13px] font-normal leading-5 text-[#dedede] shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
            <MarkdownRenderer
              markdown={item.content}
              className="text-inherit"
              contentClassName="text-[13px] leading-5"
              componentsOverride={{ ...COMPACT_MARKDOWN_COMPONENTS, a: ({ children, href = '' }) => renderMessageLink(children, href) }}
            />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#1b1b1d] to-transparent" />
          </div>
          <div className="mt-1.5 flex items-center gap-1 px-1 opacity-70 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={() => void handleCopyPrompt(syntheticMessage)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-[#8b949e] hover:bg-[#242424] hover:text-[#d6d6d6]"
              title="Copy prompt"
              aria-label="Copy prompt"
            >
              {copiedMessageId === item.messageId ? <Check size={11} /> : <Copy size={11} />}
              {copiedMessageId === item.messageId ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => onEditPrompt(item.messageId)}
              disabled={isRunning}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-[#8b949e] hover:bg-[#242424] hover:text-[#d6d6d6] disabled:cursor-not-allowed disabled:opacity-40"
              title="Edit prompt and rewind context"
              aria-label="Edit prompt and rewind context"
            >
              <Edit3 size={11} />
              Edit
            </button>
          </div>
        </div>
      );
    }

    if (item.kind === 'assistant_text') {
      return (
        <MarkdownRenderer
          key={item.id}
          markdown={item.content}
          className="min-w-0 max-w-full overflow-hidden text-[#d6d6d6]"
          contentClassName="break-words font-sans text-[13px] font-normal leading-5 [&>*+*]:mt-1.5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
          componentsOverride={{ ...COMPACT_MARKDOWN_COMPONENTS, a: ({ children, href = '' }) => renderMessageLink(children, href) }}
        />
      );
    }

    if (item.kind === 'tool_group') {
      return <ToolGroup key={item.id} item={item} onOpenFile={onOpenDiffFile} />;
    }

    if (item.kind === 'run_details') {
      return <RunDetails key={item.id} item={item} />;
    }

    if (item.kind === 'status_summary') {
      const tone =
        item.status === 'error'
          ? 'text-[#f85149]'
          : item.status === 'warning'
            ? 'text-[#c9a46a]'
            : item.status === 'success'
              ? 'text-[#56d364]'
              : 'text-[#8e8e93]';
      return (
        <div key={item.id} className={`min-w-0 max-w-full break-words font-sans text-[12px] font-medium leading-5 ${tone}`}>
          {item.text}
        </div>
      );
    }

    if (item.kind === 'patch_card') {
      const isPending = item.status === 'pending';
      const isRemovalHeavy = item.removed > item.added;
      return (
        <div key={item.id} className="overflow-hidden rounded-[20px] border border-[#303030] bg-[#141414] shadow-[0_12px_36px_rgba(0,0,0,0.18)]">
          <div className="flex items-center gap-2 border-b border-[#282828] px-4 py-3">
            <FileCode2 size={15} className="shrink-0 text-[#7dd3fc]" />
            <button
              type="button"
              onClick={() => onOpenDiffFile?.(item.filePath)}
              className="min-w-0 truncate text-left font-sans text-[12px] font-medium leading-5 text-[#bfbfbf] hover:text-[#e6e6e6]"
              title={`Open ${item.filePath}`}
            >
              {item.title}
            </button>
            <div className="ml-auto flex shrink-0 items-center gap-1.5 font-sans text-[12px] font-medium">
              {item.added > 0 ? <span className="text-[#2fbf71]">+{item.added}</span> : null}
              {item.removed > 0 ? <span className="text-[#ff5c8a]">-{item.removed}</span> : null}
            </div>
          </div>
          {item.explanation ? <div className="px-4 py-2 text-[12px] leading-5 text-[#8e8e93]">{item.explanation}</div> : null}
          <div className={`max-h-36 overflow-hidden border-l-4 ${isRemovalHeavy ? 'border-[#b7425a]' : 'border-[#2f9f61]'} bg-[#101010] py-2 font-mono text-[11px] leading-5`}>
            {renderDiff(item.diff)}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-[#282828] px-4 py-2 text-[10px] uppercase tracking-[0.16em] text-[#777]">
            <span>
              {item.hunks} hunk{item.hunks === 1 ? '' : 's'} · {item.status}
            </span>
            {isPending && executionPolicy !== 'auto' ? (
              <span className="flex items-center gap-2">
                <button type="button" onClick={() => onRejectDiff(item.diffId)} className="rounded border border-[#3a2a2f] px-2 py-1 text-[#ff7b8a] hover:bg-[#2d1517]">
                  Reject
                </button>
                <button type="button" onClick={() => onAcceptDiff(item.diffId)} className="rounded bg-[#238636] px-2 py-1 text-white hover:bg-[#2ea043]">
                  Accept
                </button>
              </span>
            ) : (
              <span className={executionPolicyMeta.accentClassName}>{item.status === 'applied' ? 'Applied' : executionPolicyMeta.label}</span>
            )}
          </div>
        </div>
      );
    }

    if (item.kind === 'file_group') {
      return (
        <button
          key={item.id}
          type="button"
          onClick={() => item.files[0] && onOpenDiffFile?.(item.files[0])}
          className="inline-flex items-center gap-2 rounded-lg px-1 font-sans text-[12px] font-medium leading-5 text-[#8e8e93] hover:text-[#d6d6d6]"
          title={item.files.join('\n')}
        >
          <ChevronRight size={18} />
          {item.count} Files
        </button>
      );
    }

    if (item.kind === 'review_gate') {
      return (
        <div key={item.id} className="flex items-center justify-end">
          <button
            type="button"
            onClick={() => pendingDiffs[0] && onOpenDiffFile?.(pendingDiffs[0].filePath)}
            className="rounded-lg bg-[#7a7a7a] px-3 py-1.5 font-sans text-[12px] font-medium leading-5 text-white hover:bg-[#8b8b8b]"
          >
            Review
          </button>
        </div>
      );
    }

    if (item.kind === 'validation_summary') {
      const tone = item.status === 'passed' ? 'text-[#56d364]' : item.status === 'failed' ? 'text-[#ff7b8a]' : 'text-[#c9a46a]';
      return (
        <div key={item.id} className="min-w-0 max-w-full overflow-hidden rounded-lg border border-[#303030] bg-[#131313] px-3 py-2">
        <div className={`break-words text-[12px] font-medium leading-3 ${tone}`}>
            {item.status} · {item.command}
          </div>
          {item.output ? <pre className="mt-1 max-h-28 max-w-full overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-[#8e8e93]">{item.output}</pre> : null}
        </div>
      );
    }

    return (
      <div key={item.id} className="min-w-0 max-w-full overflow-hidden break-words rounded-lg border border-[#4a242a] bg-[#1f1114] px-3 py-2 text-[13px] leading-5 text-[#ff9aa8]">
        {item.text}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col border-l border-[#30363d] bg-[#0d1117] font-sans text-xs text-[#e6edf3]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#30363d] px-3 py-2">
        <Bot size={14} className="text-[#58a6ff]" />
        <span className="text-[10px] uppercase tracking-wider text-[#8b949e]">Agent</span>
        {activeProjectName ? (
          <span className="rounded-full border border-[#1f6feb66] bg-[#1f6feb22] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.18em] text-[#79b8ff]">
            {activeProjectName}
          </span>
        ) : null}
        {visibleKnowledgeGraph ? (
          <button
            type="button"
            onClick={onOpenKnowledgeGraph}
            title={`${visibleKnowledgeGraph.nodeCount} files · ${visibleKnowledgeGraph.edgeCount} import edges`}
            className="inline-flex items-center gap-1 rounded-full border border-[#2ea04366] bg-[#2ea04322] px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.14em] text-[#56d364] hover:bg-[#2ea04333]"
          >
            <Share2 size={10} />
            Knowledge graph
          </button>
        ) : null}
        <span className="ml-auto truncate text-[10px] text-[#6e7681]">{providerSummary}</span>
        <button
          type="button"
          onClick={onOpenModelConfig}
          className="rounded p-1 text-[#8b949e] hover:bg-[#161b22] hover:text-[#79b8ff]"
          title="Model Configuration"
          aria-label="Model Configuration"
        >
          <Settings size={14} />
        </button>
      </div>

      {session?.runInfo ? <RunHeader info={session.runInfo} running={isRunning} onStop={onCancelRun} /> : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          className={`flex flex-col gap-2 border-b border-[#242424] px-2 py-2 ${
            hasClarifyingQuestions ? 'min-h-0 flex-[3] overflow-hidden' : 'shrink-0'
          }`}
        >
        <div className="shrink-0">
        <SessionListSection
          sessions={sessions}
          activeSessionId={session?.id ?? null}
          activeProjectName={activeProjectName}
          onSelectSession={onSelectSession}
          onRenameSession={onRenameSession}
          onDeleteSession={onDeleteSession}
        />
        </div>
        <ToolApprovalCard approvals={pendingApprovals} onResolved={(toolCallId) => onApprovalResolved?.(toolCallId)} />
        <div className={hasClarifyingQuestions ? 'min-h-0 flex-1' : undefined}>
        <PlanClarificationPanel
          questions={session?.clarifyingQuestions ?? []}
          answers={session?.clarifyingQuestionAnswers ?? {}}
          onAnswersChange={onClarifyingAnswersChange}
          disabled={isRunning}
          onSubmitAnswers={onSubmitPrompt}
        />
        </div>
          <div className="flex shrink-0 items-center justify-between gap-3 px-1 text-[9px] uppercase tracking-[0.18em] text-[#6e7681]">
            <span className="truncate">{modeContract(agentMode)}</span>
            <span
              className={
                session?.runtimeStatus === 'needs_review'
                  ? 'shrink-0 text-[#f0883e]'
                  : session?.runtimeStatus === 'verified'
                    ? 'shrink-0 text-[#3fb950]'
                    : 'shrink-0 text-[#58a6ff]'
              }
            >
              {formatPhaseLabel(session?.runtimePhase)}
            </span>
          </div>
        </div>

        <div
          className={`min-h-0 overflow-y-auto px-4 py-5 ${
            hasClarifyingQuestions ? 'flex-1 shrink' : 'flex-1'
          }`}
        >
          <MissionBoard runFeed={session?.runFeed} />
          {agentTimeline.length === 0 ? (
            <p className="mt-6 text-center text-[13px] text-[#6e7681]">Describe a task to get started</p>
          ) : (
            <div className="min-w-0 space-y-3">
              {agentTimeline.map(renderTimelineItem)}
              <PlanLink
                filePath={session?.planMarkdown?.filePath}
                disabled={isRunning}
                buildStatus={visiblePlanBuildStatus}
                onView={handleOpenPlanFile}
                onRun={handleBuildFromPlan}
              />
              {isRunning && (
                <div className="flex items-center gap-2 font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
                  <Loader2 size={18} className="animate-spin" />
                  <span>
                    {reconnecting
                      ? `Connection lost. Reconnecting (${reconnecting.attempt}/${reconnecting.max})…`
                      : offline
                        ? OFFLINE_RUNNING_TEXT
                        : session?.waitingForSlot
                        ? 'Approved. Waiting for a free run slot; the task continues when one opens.'
                        : reattached
                          ? 'Reconnected to the running task'
                          : getWorkingLabel(agentMode)}
                  </span>
                </div>
              )}
              {!isRunning && session?.status === 'interrupted' && session.connectionLost && onReconnect && (
                <div className="flex items-center gap-2 font-sans text-[12px] font-medium leading-5 text-[#8e8e93]">
                  <span>Connection lost. The task may still be running.</span>
                  <button
                    type="button"
                    onClick={onReconnect}
                    className="rounded-md border border-[#3a3a3c] px-2 py-0.5 text-[12px] font-medium text-[#e5e5ea] hover:bg-[#2c2c2e]"
                  >
                    Try again
                  </button>
                </div>
              )}
            </div>
          )}
          {showRunLimitNotice ? <ActiveRunsNotice /> : null}
          <div ref={chatEndRef} />
        </div>
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {describeRunStatus({ isRunning, reconnecting, offline, reattached, waitingForSlot: session?.waitingForSlot, sessionStatus: session?.status })}
      </div>
      {steerError ? (
        <div role="alert" className="flex-shrink-0 border-t border-[#5b1d1d] bg-[#2a1214] px-3 py-1.5 font-sans text-[11px] text-[#ffa198]">
          {steerError}
        </div>
      ) : null}
      {steerWaiting && isRunning ? (
        <div role="status" aria-live="polite" data-testid="steer-waiting-note" className="flex-shrink-0 border-t border-[#242424] bg-[#0d1117] px-3 py-1.5 font-sans text-[11px] text-[#8b949e]">
          The agent is waiting for your approval above. It reads your message as soon as you answer.
        </div>
      ) : null}
      {isRunning && onEditQueued && onRemoveQueued ? (
        <QueuedMessages messages={session?.queuedMessages ?? []} onEdit={onEditQueued} onRemove={onRemoveQueued} />
      ) : null}
      <PendingSkills rootPath={projectRootPath} running={isRunning} />
      <ActiveRunsNotice variant="always" />
      <CollapsibleSection title="Permission rules" defaultOpen={false} compact className="flex-shrink-0 border-t border-[#242424] bg-[#0d1117] px-2 py-1"><PermissionRulesPanel rootPath={projectRootPath ?? null} /></CollapsibleSection>
      {reviewNotice && (
        <p role="status" className="flex flex-shrink-0 items-center gap-3 border-t border-[#242424] bg-[#0d1117] px-3 py-2 text-[13px] text-ink-200">
          <span className="min-w-0 flex-1">{reviewNotice.text}</span>
          {reviewNotice.done && <Link href="/runs" className="text-accent underline underline-offset-4">Open Runs</Link>}
          <button type="button" className="min-h-6 px-1 text-ink-400 hover:text-ink-100" onClick={() => setReviewNotice(null)}>Dismiss</button>
        </p>
      )}
      <form data-agent-composer onSubmit={handleSubmit} className="flex-shrink-0 border-t border-[#242424] bg-[#0d1117] p-2">
        {showSlashPicker ? (
          <SlashCommandPicker
            commands={slashCommands}
            query={slashText ?? ''}
            onPick={(name) => {
              setPrompt(`/${name} `);
              setPromptMentions([]);
            }}
            onDismiss={() => setDismissedSlashPrompt(prompt)}
          />
        ) : null}
        <div className="rounded-xl border border-[#30363d] bg-[#161b22] px-3 py-2 shadow-[0_-8px_24px_rgba(0,0,0,0.12)]">
          <FileMentionInput value={prompt} mentions={promptMentions} onChange={(nextValue, nextMentions) => { setPrompt(nextValue); setPromptMentions(nextMentions); }} onSubmit={(nextValue, nextMentions, options) => { const trimmed = nextValue.trim(); if (!trimmed) return; if (isRunning && onSteer) { sendSteer(trimmed, nextMentions, options?.now ? 'steer' : 'queue'); return; } if (isRunning) return; onSubmitPrompt(trimmed, nextMentions); setPrompt(''); setPromptMentions([]); }} mentionIndex={effectiveIndex} indexStatus={indexStatus} indexError={indexError} openFiles={openFiles} recentFiles={recentFiles} currentEditorFilePath={currentEditorFilePath} disabled={false} placeholder={isRunning ? 'Steer the live run…' : 'Plan, Build, / for skills, @ for context'} />
          <div className="mt-1.5 flex flex-wrap items-center gap-x-1 gap-y-1">
            <div className="flex shrink-0 items-center gap-1">
              <ExecutionPolicySelector policy={executionPolicy} disabled={isRunning} onChange={onExecutionPolicyChange} />
              <AgentModeSelector mode={agentMode} disabled={isRunning} onChange={onAgentModeChange} />
              <ScaleProfileSelector profile={scaleProfile} disabled={isRunning} onChange={onScaleProfileChange} />
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <TokenUsageSpinbar />
            <button
              type="button"
              onClick={onGenerateDiagram}
              disabled={!canGenerateDiagram || isRunning}
              title="Generate Diagram"
              aria-label="Generate Diagram"
              className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[#58a6ff] hover:bg-[#21262d] hover:text-[#79b8ff] disabled:cursor-not-allowed disabled:text-[#484f58] disabled:hover:bg-transparent"
            >
              <Layers3 size={11} />
            </button>
            <button
              type="button"
              onClick={onOpenAppPlanner}
              title="App Planner"
              aria-label="App Planner"
              className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[#58a6ff] hover:bg-[#21262d] hover:text-[#79b8ff]"
            >
              <Sparkles size={11} />
            </button>
              <button
                type="button"
                title="Attach context"
                aria-label="Attach context"
                className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[#8b949e] hover:bg-[#21262d] hover:text-[#c9d1d9]"
              >
                <Paperclip size={11} />
              </button>
              <button
                type="button"
                title="Voice input"
                aria-label="Voice input"
                className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[#8b949e] hover:bg-[#21262d] hover:text-[#c9d1d9]"
              >
                <Mic size={11} />
              </button>
              {isRunning && onSteer && prompt.trim() ? (
                <button type="button" onClick={() => sendSteer(prompt.trim(), promptMentions, 'steer')} aria-label="Send now, without waiting for the agent's current step" title="Send now (Ctrl or Cmd+Enter). Enter sends it after the current step." className="ml-0.5 inline-flex min-h-6 items-center justify-center rounded-full border border-[#30363d] px-1.5 py-1 font-sans text-[8.5px] font-medium leading-none text-[#c9d1d9] hover:bg-[#21262d]">
                  Send now
                </button>
              ) : null}
              {isRunning ? (
                <button type="button" onClick={onCancelRun} aria-label="Stop the agent run" title="Stop" className="ml-0.5 inline-flex min-h-6 min-w-6 items-center justify-center rounded-full bg-[#b91c1c] px-1.5 py-1 font-sans text-[8.5px] font-medium leading-none text-white">
                  Stop
                </button>
              ) : (
                <button type="submit" disabled={!prompt.trim()} className="ml-0.5 inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-[#238636] text-white hover:bg-[#2ea043] disabled:opacity-40" aria-label="Submit prompt">
                  <Zap size={10} />
                </button>
              )}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
