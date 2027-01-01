'use client';

import { readableAnswers } from '@/lib/code-space/clarificationAnswers';
import { CheckLine } from './CheckLine';
import React, { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type SetStateAction } from 'react';
import { conversationFileName, conversationJson, conversationMarkdown } from '@/lib/code-space/transcript';
import { downloadTextFile } from '@/lib/export/download';
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, ChevronRight, ChevronUp, Columns2, Copy, Cpu, Download, Ellipsis, ExternalLink, FileDiff, FileSearch, FilePen, FoldVertical, Folder, FolderInput, GitBranch, Layers, Loader2, Mic, Minimize2, PanelLeftOpen, PanelRightOpen, Pencil, Plug, RefreshCw, Share2, ShieldCheck, Square, Undo2, Workflow } from 'lucide-react';
import { Button, Dialog, IconButton, Menu } from '@/components/ui';
import type { CodeSpaceAgentSession, CodeSpaceMessage, ReplyFeedback } from '@/lib/code-space/core';
import { ReplyRating } from './ReplyRating';
import { useReplyMarks } from './useReplyMarks';
import { UndoLine } from '@/components/ui/UndoLine';
import { answersOf, FoldedAside, longAsides } from '@/components/ui/FoldedAside';
import { undoProjectMemoryChange } from './memoryRequests';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { getCodeSpaceExecutionPolicyMeta, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import { buildPlanImplementationPrompt, type CodeSpacePromptOptions } from '@/lib/code-space/planBuild';
import { TodayTokens } from './TodayTokens';
import { AccessPicker } from './AccessPicker';
import { AgentPicker } from './AgentPicker';
import { AgentModelPicker } from './AgentModelPicker';
import { useAgentViews } from '@/components/agents/useAgentViews';
import type { AgentChoice } from './agentChoice';
import { ModelPicker } from './ModelPicker';
import { shortModelName } from '@/lib/models/names';
import { ModePicker, EffortPicker } from './RunSettings';
import { EFFORT_LABELS, asEffortLevel, fitEffort, type EffortLevel } from '@/lib/agent/providers/effort';
import { ReviewGateCard } from './ReviewGateCard';
import { DiffView } from './DiffView';
import { LineNotes } from './LineNotesPanel';
import { withLineNotes } from './lineNotesStore';
import { matchesShortcut } from '@/lib/code-space/client/shortcuts';
import type { DiffConfirmationState } from './workspace/types';
import { MissionBoard } from './MissionBoard';
import { type ConversationRow, ResumeDialog, compactConversation, HelpDialog, SkillsDialog, UsageDialog, AgentsDialog, HooksDialog, StatusDialog, EffortDialog, DoctorDialog, RecapDialog, SandboxDialog, KeybindingsDialog, DebugDialog, EvalReviewDialog } from './CommandDialogs';
import { APP_COMMANDS, INIT_REQUEST, cdRequest, parseAppCommand, loopRequest, simplifyRequest, subtaskRequest, type AppCommandName } from '@/lib/code-space/client/appCommands';
import { RequirementChecklist } from './RequirementChecklist';
import { Elapsed, RunHeader, useNow } from './RunHeader';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { needsStopAsk } from '@/components/shared/stopRule';
import { formatDuration } from '@/lib/code-space/runInfo';
import { touchKeyboard, FileMentionInput, type MessageBox } from './FileMentionInput';
import { AppCard } from '@/components/chat/AppCard';
import { stopConversationLive } from '@/lib/mcpApps/liveCards';
import { NEW_CONVERSATION, takeCardBlock } from '@/lib/mcpApps/cardContext';
import { PictureButton, PictureTray } from './pictures/PictureTray';
import { PointingButton, PointingTray, usePointingDraft } from './pointing/PointingComposer';
import { AttachedFiles } from '@/components/shared/AttachedFiles';
import { draftWithAsk, focusAtEnd, takeAsk } from '@/lib/plugins/draft';
import { isPictureFile, usePictureDraft, type DraftPicture } from './pictures/pictureDraft';
import { FileButton, FileTray, useFileDraft } from '@/components/phone/FileDraft';
import { DropCover, useFileDrop } from '@/components/composer/useFileDrop';
import { BrowserEvidenceGroup } from './BrowserEvidenceCard';
import { PlanClarificationPanel } from './PlanClarificationPanel';
import { ToolApprovalCard } from './ToolApprovalCard';
import { AppActionCard } from './AppActionCard';
import { describeRunStatus, OFFLINE_RUNNING_TEXT, SLOW_REPLY_MS } from './workspace/runStatus';
import { useOffline } from './workspace/useOffline';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { PlanLink } from './PlanLink';
import { WorkflowRunCard } from './WorkflowRunCard';
import { SaveRunAsWorkflow } from './SaveRunAsWorkflow';
import { markConversationReviewed, ReviewFixLinks } from './ReviewFixLinks';
import { StudyCards } from '@/components/reverse/StudyCards';
import { PlanRevisionPanel } from './PlanRevisionPanel';
import { SideQuestionPanel } from './SideQuestionPanel';
import type { CodeSpacePendingDiff } from '@/components/code-space/diffHunks';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import type { FileMentionIndex } from '@/lib/code-space/mentions/index';
import { buildMentionIndex } from '@/lib/code-space/mentions/index';
import type { MentionIndexStatus } from '@/lib/code-space/mentions/useMentionIndex';
import type { SelectedMention } from '@/lib/code-space/mentions/types';
import { MentionChip } from './mentions/MentionChip';
import { buildAgentTimeline, type AgentTimelineItem } from './agentTimeline';
import { OwnCopyCard } from './OwnCopyCard';
import { FolderMergeBanner } from './FolderMergeBanner';
import { MergeQueuePanel } from './MergeQueuePanel';
import { sanitizeAgentDisplayText } from '@/lib/code-space/agent/displaySanitizer';
import { isRunLimitMessage } from '@/lib/code-space/runLimitMessage';
import { WakeStrip } from './WakeStrip';
import { RenameField } from './RenameField';
import { ActiveRunsNotice } from './ActiveRunsNotice';
import { PendingSkills } from './PendingSkills';
import { QueuedMessages } from './QueuedMessages';
import { PermissionRulesPanel } from './PermissionRulesPanel';
import { ToolServersScreen } from './ToolServersScreen';
import { SlashCommandPicker } from './SlashCommandPicker';
import { fetchCommands, type SlashCommand } from '@/lib/code-space/client/commandRequests';
import { fetchServerResources } from '@/lib/code-space/client/serverResourceRequests';
import type { ServerResourceRef } from '@/lib/code-space/mentions/serverResourceMentions';
import { filterCommands } from '@/lib/code-space/client/slashPicker';
import { ProjectBar, type ProjectBarProps } from './ProjectBar';
import { useVoiceInput } from './voice/useVoiceInput';
import { VoiceBar } from './voice/VoiceBar';
import Link from 'next/link';
import { useDiagramStore } from '@/lib/state/store';
import { parseReviewCommand, reviewSourceOf, type ReviewRequest } from '@/lib/code-space/client/reviewCommand';
import { bestCostLine, parseBestCommand } from '@/lib/code-space/client/bestCommand';
import { startBestTries } from '@/components/runs/bestOfTries';
import { parseAuditCommand } from '@/lib/code-space/client/auditCommand';
import { startAudit, startReview } from '@/components/runs/runsApi';
import { getApiKey } from './workspace/helpers';
import { ImproveCard } from '@/components/improve/ImproveCard';
import { ImproveGoal } from '@/components/improve/ImproveGoal';
import { proposeImproveCard, type ImproveCardProposal, type ImproveProvider } from '@/lib/code-space/client/improveRequests';
import { parseImproveCommand } from '@/lib/code-space/client/improveCommand';
import { planBranch } from './workspace/branchConversation';
import { useRegisterPaletteCommands } from '@/components/command-palette/CommandPaletteProvider';
import { BranchBanner } from './BranchBanner';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { PictureProgress } from '@/components/media/PictureProgress';
import type { JobView } from '@/lib/media/jobView';

/** Built in, so it is offered in every project. The server reads it from the message (goalStore.ts). */
const GOAL_COMMAND: SlashCommand = { name: 'goal', description: 'Keep working until a separate check says this is true', argumentHint: '<finish condition>', origin: 'app' };

const REVIEW_COMMAND: SlashCommand = { name: 'review', description: 'Reviewers check a change, then a checker rules on each finding', argumentHint: '[branch or #PR] [--base parent]', origin: 'app', aliases: ['code-review', 'security-review'] };
const BEST_COMMAND: SlashCommand = { name: 'best', description: 'Several tries at the task; the evidence picks the best one', argumentHint: '[2-4] <task>', origin: 'app' };
const IMPROVE_COMMAND: SlashCommand = { name: 'improve', description: 'Make a number a command prints better, measured on a copy', argumentHint: '<what to improve>', origin: 'app' };
const BUILT_IN: SlashCommand[] = [GOAL_COMMAND, REVIEW_COMMAND, BEST_COMMAND, IMPROVE_COMMAND, ...APP_COMMANDS];


interface AgentPanelProps {
  session: CodeSpaceAgentSession | null;
  /** The saved conversations are still being read: show that, not the welcome text. */
  loading?: boolean;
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
  /** The effort level in use for this model (see effort.ts). */
  effort?: EffortLevel;
  /** The levels this model takes; none means the model has no effort setting. */
  effortChoices?: readonly EffortLevel[];
  /** What the Off choice reads: Off where a switch turns thinking off, else Default (effortOffLabel). */
  effortOffLabel?: 'Off' | 'Default';
  onEffortChange?: (level: EffortLevel) => void;
  onOpenModelConfig: () => void;
  onGenerateDiagram: () => void;
  onAgentModeChange: (mode: CodeSpaceAgentMode) => void;
  onExecutionPolicyChange: (policy: CodeSpaceExecutionPolicy) => void;
  onThinkingChange?: (on: boolean) => void;
  /** The other agent that does this conversation's work; undefined is Codoptic's own. */
  agent?: AgentChoice;
  onAgentChange?: (agent: AgentChoice | undefined) => void;
  canGenerateDiagram: boolean;
  onSelectSession: (sessionId: string | null) => void;
  onRenameSession: (session: CodeSpaceAgentSession) => void;
  /** The conversation whose name is being edited in the header. */
  renamingId?: string | null;
  onFinishRename?: (session: CodeSpaceAgentSession, title: string | null) => void;
  /** The finished run's changes, waiting to be kept or undone. */
  diffConfirmation?: DiffConfirmationState | null;
  onDiffDecision?: (decision: 'confirm' | 'cancel') => void;
  /** Shown in the header: how to reach the panes on either side. Left out when that pane is already open. */
  onShowSessions?: () => void;
  onShowWork?: () => void;
  /** Split view: this conversation is the active pane. Only the active pane answers the window-level shortcuts. */
  paneActive?: boolean;
  /** Split view: opens another conversation beside this one. */
  onOpenBeside?: (sessionId: string | null) => void;
  onShowChanges?: () => void;
  onShowTasks?: () => void;
  onShowDetails?: () => void;
  onNewSession?: () => void;
  onNavigate?: (path: string) => void;
  /** Every other conversation, newest first, for /resume. */
  conversations?: () => ConversationRow[];
  onOpenConversation?: (sessionId: string) => void;
  /** Background tasks of this conversation: working now, and all that are listed. */
  taskCount?: { running: number; all: number };
  changeCount?: number;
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
  /** Send a message again that never reached the agent (offline). Only offered for such a message. */
  onRetryNotSent?: (messageId: string) => void;
  /** Start a new conversation from this message (see planBranch for which messages allow it). */
  onBranchFromMessage?: (messageId: string, name?: string) => void;
  /** Marks a finished reply good or bad (null clears it). A bad reason is saved with the reply and never applied on its own. */
  onRateReply?: (messageId: string, feedback: ReplyFeedback | null) => void;
  onCancelRun: () => void;
  /** Try again after the connection to a still-running task was lost. */
  onReconnect?: () => void;
  onAcceptDiff: (diffId: string) => void;
  onRejectDiff: (diffId: string) => void;
  onOpenDiffFile?: (filePath: string) => void;
  onOpenPlanFile?: (filePath: string) => void;
  /** Opens a project file in the editor, such as a goal's mission document. */
  onOpenMissionFile?: (filePath: string) => void;
  onOpenKnowledgeGraph?: () => void;
  onBuildFromPlan?: (filePath: string) => void;
  draftPrompt?: string;
  draftPromptVersion?: number;
  /** Called once an inserted draft has been put in the composer. */
  onDraftApplied?: () => void;
  /** A dialog another part of the page asks for. A new `at` opens it again. */
  openDialog?: { which: 'rules' | 'servers'; at: number } | null;
  mentionIndex?: FileMentionIndex;
  indexStatus?: MentionIndexStatus;
  indexError?: string;
  openFiles?: ReadonlyArray<string>;
  recentFiles?: ReadonlyArray<string>;
  currentEditorFilePath?: string;
  filePaths?: string[];
  /** The open project's root, used to load its custom slash commands for the picker. */
  projectRootPath?: string;
  /** Folder and branch switching under the message box. */
  projectBar?: Omit<ProjectBarProps, 'locked'>;
  /** Folders opened lately, with the conversation each was left on. Shown on the start screen when no folder is open. */
  startFolders?: ReadonlyArray<{ path: string; name: string; conversation?: string }>;
  onOpenStartFolder?: (path: string) => void;
}

/**
 * "Branch from here" for one message. When the message cannot start a branch, the button is disabled and its
 * tooltip says why, so the person is not left guessing.
 */
function BranchButton({ session, messageId, onBranch }: { session: CodeSpaceAgentSession; messageId: string; onBranch: (messageId: string) => void }) {
  const plan = planBranch(session, messageId);
  const reason = plan.ok ? undefined : plan.reason;
  return (
    <IconButton
      icon={GitBranch}
      size="sm"
      label={reason ? `Branch from here unavailable: ${reason}` : 'Branch from here'}
      tip={reason ?? 'New chat from here. Files stay as they are.'}
      disabled={!plan.ok}
      onClick={() => onBranch(messageId)}
    />
  );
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

/** A person's own line breaks are kept. */
const UserParagraph = ({ children }: { children?: React.ReactNode }) => <p className="my-0 whitespace-pre-wrap break-words text-inherit">{children}</p>;

function renderMessageLink(children: React.ReactNode, href = '', onOpen?: (mention: SelectedMention) => void) {
  const mention = mentionFromLink(children, href);
  if (mention) return <MentionChip mention={mention} onOpen={mention.type === 'folder' ? undefined : onOpen} />;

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

export const COMPACT_MARKDOWN_COMPONENTS = {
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
    <h4 className="mb-0.5 mt-1 text-[13px] font-medium leading-5 text-inherit">{children}</h4>
  ),
  p: ({ children }: { children?: React.ReactNode }) => (
    <p className="my-0 break-words text-inherit">{children}</p>
  ),
  ul: ({ children }: { children?: React.ReactNode }) => (
    <ul className="my-0 list-disc space-y-1 pl-5 text-inherit">{children}</ul>
  ),
  ol: ({ children }: { children?: React.ReactNode }) => (
    <ol className="my-0 list-decimal space-y-1 pl-5 text-inherit">{children}</ol>
  ),
  li: ({ children }: { children?: React.ReactNode }) => <li className="pl-1 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 [&>p]:my-0">{children}</li>,
  pre: ({ children }: { children?: React.ReactNode }) => (
    <pre className="my-2 max-h-80 max-w-full overflow-auto rounded-lg border border-ink-700 bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-200">
      {children}
    </pre>
  ),
  // A fenced block's code has a language class and sits in the block's own box: only words in a line get the small inline box.
  code: ({ children, className }: { children?: React.ReactNode; className?: string }) =>
    className ? (
      <code className={`${className} font-mono`}>{children}</code>
    ) : (
      <code className="rounded border border-ink-700 bg-ink-950 px-1 py-0.5 [overflow-wrap:anywhere] font-mono text-[0.92em] text-accent">
        {children}
      </code>
    ),
};

const PATCH_WORD: Record<string, string> = { applied: 'Applied', pending: 'Waiting', failed: 'Not applied', rejected: 'Undone' };

/** A long message is folded to a readable height, with a way to see all of it. */
function LongText({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (box.current) setLong(box.current.scrollHeight > 260);
  }, [children]);
  return (
    <>
      <div ref={box} className={open ? '' : 'max-h-[240px] overflow-hidden'}>{children}</div>
      {long && (
        <IconButton icon={open ? ChevronUp : ChevronDown} size="sm" label={open ? 'Show less' : 'Show all of it'} tip={open ? 'Show less' : 'Show all of it'} aria-expanded={open} onClick={() => setOpen(!open)} />
      )}
    </>
  );
}

/** The newest rows are always drawn in full; older ones may be skipped until they scroll near. */
const RECENT_ROWS = 6;

function getWorkingLabel(mode: CodeSpaceAgentMode) {
  if (mode === 'plan') return 'Planning…';
  if (mode === 'ask') return 'Reading the project…';
  return 'Working…';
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

/** A picture a tool returned: small on the line, and opened larger in a dialog. */
function ToolPicture({ picture, label }: { picture: string; label: string }) {
  const [larger, setLarger] = useState(false);
  const src = `/api/code-space/attachment?id=${encodeURIComponent(picture)}`;
  return (
    <>
      <button type="button" onClick={() => setLarger(true)} aria-label={`Open the picture from ${label} larger`} className="ui-target rounded border border-ink-700 bg-ink-950 p-0.5 hover:border-accent">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={`Picture from ${label}`} className="max-h-20 max-w-[160px] rounded object-contain" />
      </button>
      {larger ? (
        <Dialog title={`Picture from ${label}`} onClose={() => setLarger(false)} width={900}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={`Picture from ${label}`} className="mx-auto max-h-[70vh] max-w-full object-contain" />
        </Dialog>
      ) : null}
    </>
  );
}

/** Consecutive tool calls as one line ("Read 3 files, ran 1 command"); expands to each call and its output. */
export function ToolGroup({
  item,
  conversation,
  onOpenFile,
  onUndo,
  rootPath,
  onPictureChange,
  onPictureUse,
}: {
  item: Extract<AgentTimelineItem, { kind: 'tool_group' }>;
  rootPath?: string;
  /** The conversation the group is in: an app view's line for the model waits there (lib/mcpApps/cardContext.ts). */
  conversation?: string;
  onOpenFile?: (filePath: string) => void;
  onUndo?: (token: string) => Promise<string | null>;
  onPictureChange?: (job: JobView, file: File) => void;
  onPictureUse?: (job: JobView, file: File) => void;
}) {
  const [open, setOpen] = useState(false);
  const [openCall, setOpenCall] = useState<string | null>(null);
  const tone = item.failed ? 'text-warn' : 'text-ink-400';
  return (
    <div className={`min-w-0 max-w-full font-sans text-[13px] font-medium leading-5 ${tone}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="ui-row inline-flex min-w-0 max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-ink-850 hover:text-ink-200"
      >
        {item.running ? (
          <Loader2 size={11} className="shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <ChevronRight size={11} aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        )}
        <span className="truncate">{item.text}</span>
        {item.failed ? <span className="shrink-0 text-[13px] text-warn">· {item.failed} failed</span> : null}
      </button>
      {item.calls.map((call) =>
        call.reportHref ? (
          <a key={call.id} href={call.reportHref} target="_blank" rel="noreferrer" className="ui-row flex min-h-11 w-fit max-w-full items-center gap-2 rounded px-1 text-accent hover:underline">
            <FileSearch size={16} aria-hidden className="shrink-0" />
            <span className="truncate">Open the research report</span>
          </a>
        ) : null,
      )}
      {item.calls.map((call) =>
        call.pictures?.length || call.links?.length ? (
          <div key={`media:${call.id}`} className="flex min-w-0 max-w-full flex-wrap items-center gap-2 px-1 py-1 font-normal">
            {call.pictures?.map((picture) => (
              <ToolPicture key={picture} picture={picture} label={call.label} />
            ))}
            {call.links?.map((link) => (
              <a key={link.uri} href={link.uri} target="_blank" rel="noopener noreferrer" className="ui-row inline-flex min-h-11 max-w-full items-center gap-1.5 rounded px-1 text-accent hover:underline">
                <ExternalLink size={12} aria-hidden className="shrink-0" />
                <span className="truncate">{link.name}</span>
              </a>
            ))}
          </div>
        ) : null,
      )}
      {item.calls.map((call) => (call.card ? <AppCard key={`card:${call.id}`} server={call.card.server} tool={call.card.tool} uri={call.card.uri} text={call.detail} conversation={conversation} keep={{ key: call.card.key, htmlHash: call.card.htmlHash, resultId: call.card.resultId }} /> : null))}
      {/* On the collapsed line too: a memory just saved must be undoable without opening the group. */}
      {onUndo ? item.calls.map((call) => (call.undo ? <UndoLine key={`undo:${call.undo.token}`} undo={call.undo} onUndo={onUndo} /> : null)) : null}
      {open ? (
        <ul className="mt-1 space-y-0.5 border-l border-ink-700 pl-3 text-[13px] font-normal">
          {item.calls.map((call) => {
            const expanded = openCall === call.id;
            const statusTone = call.status === 'error' ? 'text-danger' : call.status === 'success' ? 'text-ink-400' : 'text-accent';
            return (
              <li key={call.id} className="min-w-0">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpenCall(expanded ? null : call.id)}
                    disabled={!call.detail}
                    className={`ui-target min-w-0 truncate rounded px-1 text-left hover:bg-ink-850 hover:text-ink-200 disabled:hover:bg-transparent ${statusTone}`}
                    title={call.label}
                  >
                    {call.label}
                  </button>
                  {call.filePath && onOpenFile ? (
                    <button
                      type="button"
                      onClick={() => onOpenFile(call.filePath!)}
                      className="shrink-0 rounded p-0.5 text-ink-400 hover:bg-ink-850 hover:text-ink-200"
                      aria-label={`Open ${call.filePath}`}
                      title={`Open ${call.filePath}`}
                    >
                      <ExternalLink size={10} />
                    </button>
                  ) : null}
                </div>
                {call.jobId ? <div className="mt-1"><PictureProgress jobId={call.jobId} variant="row" onChangeIt={onPictureChange} onUse={onPictureUse} /></div> : null}
                {call.picturePath && rootPath ? (
                  <figure className="mt-1 overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
                    {/* The picture is read from the project through the assets route; the file is never run. */}
                    <img
                      src={`/api/code-space/assets?${new URLSearchParams({ rootPath, path: call.picturePath }).toString()}`}
                      alt={call.picturePath}
                      className="max-h-64 w-full object-contain"
                    />
                    <figcaption className="flex min-w-0 items-center gap-2 px-2 py-1 font-mono text-[12px] text-ink-400">
                      <span className="min-w-0 flex-1 truncate">{call.picturePath}</span>
                      {onOpenFile ? (
                        <button type="button" onClick={() => onOpenFile(call.picturePath!)} className="shrink-0 rounded px-1.5 py-0.5 hover:bg-ink-850 hover:text-ink-200">Open</button>
                      ) : null}
                    </figcaption>
                  </figure>
                ) : null}
                {expanded && call.detail ? (
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-ink-700 bg-ink-950 px-2 py-1.5 font-mono text-[13px] leading-4 text-ink-200">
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
    <div className="min-w-0 max-w-full font-sans text-[13px] leading-5 text-ink-400">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="ui-row inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-ink-850 hover:text-ink-200"
      >
        <ChevronRight size={10} aria-hidden="true" className={`transition-transform ${open ? 'rotate-90' : ''}`} />
        Run details ({item.lines.length})
      </button>
      {open ? (
        <ol className="mt-1 max-h-60 space-y-0.5 overflow-auto border-l border-ink-700 pl-3">
          {item.lines.map((line) => (
            <li key={line.id} className={`break-words ${line.status === 'error' ? 'text-danger' : line.status === 'warning' ? 'text-warn' : ''}`}>
              {line.text}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/**
 * Unsent text per conversation. A pane that shows another conversation (or is replaced) keeps each conversation's words with it:
 * they come back when that conversation is shown again. In memory only, so a reload clears them.
 */
const composerDrafts = new Map<string, { text: string; mentions: SelectedMention[]; pictures: DraftPicture[] }>();

export function AgentPanel({
  session,
  loading = false,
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
  effort = 'off',
  effortChoices = [],
  effortOffLabel = 'Off',
  onEffortChange = () => undefined,
  onOpenModelConfig,
  onGenerateDiagram,
  onAgentModeChange,
  onExecutionPolicyChange,
  onThinkingChange = () => undefined,
  agent,
  onAgentChange = () => undefined,
  canGenerateDiagram,
  onSelectSession,
  onRenameSession,
  renamingId,
  onFinishRename,
  diffConfirmation = null,
  onDiffDecision,
  onShowSessions,
  onShowWork,
  paneActive = true,
  onOpenBeside,
  onShowChanges,
  onShowTasks,
  onShowDetails,
  onNewSession,
  onNavigate,
  conversations,
  onOpenConversation,
  taskCount = { running: 0, all: 0 },
  changeCount = 0,
  onSubmitPrompt,
  onSteer,
  onEditQueued,
  onRemoveQueued,
  reconnecting = null,
  reattached = false,
  onClarifyingAnswersChange,
  onEditPrompt,
  onRetryNotSent,
  onBranchFromMessage,
  onRateReply,
  onCancelRun,
  onReconnect,
  onAcceptDiff,
  onRejectDiff,
  onOpenDiffFile,
  onOpenPlanFile,
  onOpenMissionFile,
  onOpenKnowledgeGraph,
  onBuildFromPlan,
  draftPrompt,
  draftPromptVersion = 0,
  onDraftApplied,
  openDialog,
  mentionIndex,
  indexStatus = 'ready',
  indexError,
  openFiles,
  recentFiles,
  currentEditorFilePath,
  filePaths = [],
  projectRootPath,
  projectBar,
  startFolders = [],
  onOpenStartFolder,
}: AgentPanelProps) {
  // The other agents are asked only once the agent list is opened or one is chosen, so a plain conversation starts no program.
  const [agentsWanted, setAgentsWanted] = useState(false);
  const agents = useAgentViews(agentsWanted || Boolean(agent));
  const [prompt, setPrompt] = useState(() => composerDrafts.get(session?.id ?? '')?.text ?? '');
  const [improveTick, setImproveTick] = useState(0);
  const [improveCard, setImproveCard] = useState<{ card: ImproveCardProposal; root: string; name: string; sessionId: string; provider: ImproveProvider; requestId: number; pending: boolean } | null>(null);
  const improveRequests = useRef(0);
  // An app card's text is added to this chat's message box on a new line; it is never sent from here. The card's event
  // bubbles up to this panel only, so a second chat open at the same time does not receive it (components/chat/AppCard.tsx).
  const panelRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = panelRoot.current;
    if (!root) return;
    const onDraft = (event: Event) => {
      const text = String((event as CustomEvent<string>).detail ?? '').slice(0, 4000);
      setPrompt((prev) => (prev.trim() ? `${prev}\n${text}` : text).slice(0, 4000));
    };
    root.addEventListener('codoptic:draft', onDraft);
    return () => root.removeEventListener('codoptic:draft', onDraft);
  }, []);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [toolServersOpen, setToolServersOpen] = useState(false);
  const [stopAsked, setStopAsked] = useState(false);
  const [spentFollowUps, setSpentFollowUps] = useState<string | null>(null);
  const [shorten, setShorten] = useState<{ side: 'upTo' | 'from'; role: 'user' | 'assistant'; text: string } | null>(null);
  // Said once: after a few seconds it is a run like any other.
  const [reattachNoted, setReattachNoted] = useState(false);
  useEffect(() => {
    setReattachNoted(false);
    if (!reattached) return;
    const timer = setTimeout(() => setReattachNoted(true), 6_000);
    return () => clearTimeout(timer);
  }, [reattached, session?.id]);
  // NVIDIA can stay silent through a long write. After 45 seconds with no new words or steps, say so; do not stop the run.
  const lastMessage = session?.messages.at(-1);
  const progress = `${session?.messages.length ?? 0}:${lastMessage?.id ?? ''}:${lastMessage?.content.length ?? 0}:${session?.toolCalls.length ?? 0}:${session?.updatedAt ?? 0}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!isRunning) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [isRunning, progress]);
  /** Stop sits where Send does. A run that has worked for a while is not ended by a slip of the thumb. */
  /** Stop ends the run and the app cards of this conversation only: their calls stop and their frames are removed (B1). */
  const stopRun = () => {
    stopConversationLive(session?.id ?? NEW_CONVERSATION);
    onCancelRun();
  };
  const askStop = () => (needsStopAsk(session?.runInfo?.startedAt ?? Date.now()) ? setStopAsked(true) : stopRun());
  // Kept under the request's size limit with a full set of pictures beside them.
  const documents = useFileDraft(7 * 1024 * 1024);
  /** Dropped or pasted files: pictures are shrunk and previewed, the rest go as they are. */
  const pictureDraft = usePictureDraft();
  const pictures = pictureDraft;
  /** Points at the preview, waiting in the message box as chips. */
  const pointing = usePointingDraft(session?.id, projectRootPath);
  /** Change it: the words go back into the message box, with the picture attached. What was typed stays. */
  const changeWithPicture = (job: JobView, file: File) => {
    messageBox.current?.insertText(job.prompt);
    void pictures.add([file]);
  };
  /** Use it: the picture is attached to the message box. */
  const usePicture = (_job: JobView, file: File) => {
    void pictures.add([file]);
  };
  const attach = (files: File[]) => {
    const images = files.filter(isPictureFile);
    const others = files.filter((file) => !isPictureFile(file));
    if (images.length) void pictures.add(images);
    if (others.length) void documents.add(others);
  };
  const drop = useFileDrop(attach);
  const [promptMentions, setPromptMentions] = useState<SelectedMention[]>(() => composerDrafts.get(session?.id ?? '')?.mentions ?? []);
  // The composer's words for the conversation shown now, and which conversation that is (see composerDrafts).
  const composerForm = useRef<HTMLFormElement>(null);
  const composerNow = useRef({ text: prompt, mentions: promptMentions, pictures: [] as DraftPicture[] });
  const composerOwner = useRef(session?.id ?? '');
  const { items: pictureItems, replace: replacePictures } = pictureDraft;
  useEffect(() => {
    composerNow.current = { text: prompt, mentions: promptMentions, pictures: pictureItems };
  });
  useEffect(() => {
    const owner = session?.id ?? '';
    if (composerOwner.current === owner) return;
    composerDrafts.set(composerOwner.current, composerNow.current);
    composerOwner.current = owner;
    const saved = composerDrafts.get(owner);
    setPrompt(saved?.text ?? '');
    setPromptMentions(saved?.mentions ?? []);
    replacePictures(saved?.pictures ?? []);
  }, [session?.id, replacePictures]);
  // "Ask in Code" from the Plugins page: the words go after the unsent draft in this composer, once, with the caret at the end.
  useEffect(() => {
    const asked = takeAsk('code');
    if (asked === null) return;
    setPrompt((current) => draftWithAsk(current, asked));
    requestAnimationFrame(() => focusAtEnd(composerForm.current));
    // Mounted once: the composer shows before a conversation or folder is open, so the words are taken at that point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => {
    composerDrafts.set(composerOwner.current, composerNow.current);
  }, []);
  // A notice belongs to the conversation it was made in, so switching conversation does not carry it along.
  const [reviewNoticeState, setReviewNoticeState] = useState<{ sessionId: string | undefined; notice: { text: string; done?: boolean; failed?: boolean } } | null>(null);
  const reviewNotice = reviewNoticeState && reviewNoticeState.sessionId === session?.id ? reviewNoticeState.notice : null;
  const setReviewNotice = (notice: { text: string; done?: boolean; failed?: boolean } | null) => setReviewNoticeState(notice ? { sessionId: session?.id, notice } : null);
  const effortText = effort === 'off' ? effortOffLabel : EFFORT_LABELS[effort];
  const [commandDialog, setCommandDialog] = useState<'usage' | 'help' | 'skills' | 'rewind' | 'resume' | 'agents' | 'hooks' | 'status' | 'doctor' | 'recap' | 'sandbox' | 'keybindings' | 'debug' | 'eval-review' | 'effort' | null>(null);
  const [sideAsked, setSideAsked] = useState<{ text: string; at: number } | null>(null);
  const [slashCatalog, setSlashCatalog] = useState<{ rootPath: string; commands: SlashCommand[] } | null>(null);
  const [slash, setSlash] = useState<{ query: string; leading: boolean } | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const noteSlash = useCallback((token: { query: string; leading: boolean } | null) => {
    setSlash(token);
    if (!token) setSlashDismissed(false);
  }, []);
  const messageBox = useRef<MessageBox>(null);
  const voice = useVoiceInput(useCallback((text: string) => messageBox.current?.insertText(text), []));
  const slashRootRequested = useRef<string | null>(null);
  // The `@` picker offers approved tool servers' resources once the person types @ in this folder. Listing starts no server.
  const [serverResources, setServerResources] = useState<ServerResourceRef[]>([]);
  const mentionTyped = prompt.includes('@');
  useEffect(() => {
    setServerResources([]);
    if (!projectRootPath || !mentionTyped) return;
    let cancelled = false;
    void fetchServerResources(projectRootPath).then((outcome) => {
      if (!cancelled && outcome.ok) setServerResources(outcome.resources);
    });
    return () => {
      cancelled = true;
    };
  }, [projectRootPath, mentionTyped]);
  const slashCommands = slashCatalog && slashCatalog.rootPath === projectRootPath ? slashCatalog.commands : BUILT_IN;
  // Shown once the list has loaded: with matches, or (for a bare "/") to say there are none and why.
  // Without a project there is nothing more to wait for: the app's own commands are all there are.
  const slashLoaded = !projectRootPath || slashCatalog?.rootPath === projectRootPath;
  // Palette: each slash command the picker offers can be used from the palette too (it fills the prompt, as the picker does).
  useRegisterPaletteCommands(() =>
    !paneActive ? [] : slashCommands.map((command) => ({
      id: `code:slash:${command.name}`,
      title: `Use slash command /${command.name}`,
      group: 'Slash commands',
      keywords: ['slash', 'command', command.description],
      run: () => messageBox.current?.insertCommand(command.name),
    })).concat([
      // Help and the keyboard shortcuts are the same dialogs the slash commands /help and /keybindings open.
      { id: 'code:help', title: 'Help', group: 'Help', keywords: ['help', 'commands', 'what can I do'], run: () => setCommandDialog('help') },
      { id: 'code:keybindings', title: 'Keyboard shortcuts', group: 'Help', keywords: ['keyboard', 'shortcuts', 'keys', 'keybindings'], run: () => setCommandDialog('keybindings') },
    ]),
  );
  // Option+V starts speaking and, pressed again, writes it down.
  const voiceKey = voice.state === 'idle' ? voice.start : voice.state === 'listening' ? voice.finish : null;
  useEffect(() => {
    if (!paneActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut('voice', event) || event.repeat || !voiceKey) return;
      event.preventDefault();
      voiceKey();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [voiceKey, paneActive]);
  // Esc stops a running agent. Two Escapes in a row, when nothing is running, open the rewind question.
  const lastEscape = useRef(0);
  useEffect(() => {
    if (!paneActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut('stop-run', event) || event.repeat) return;
      if (commandDialog || document.querySelector('dialog[open]') || document.querySelector('[role="listbox"]')) return;
      if (isRunning) {
        event.preventDefault();
        askStop();
        return;
      }
      const now = Date.now();
      if (now - lastEscape.current < 400 && session?.messages.some((message) => message.role === 'user')) {
        event.preventDefault();
        lastEscape.current = 0;
        setCommandDialog('rewind');
        return;
      }
      lastEscape.current = now;
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [askStop, commandDialog, isRunning, session?.messages, paneActive]);
  // Ctrl+B sends the command this run is waiting on to the background, as Claude Code does.
  useEffect(() => {
    if (!paneActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (!matchesShortcut('background-command', event) || event.repeat || !isRunning) return;
      const runId = session?.runCursor?.runId;
      if (!runId) return;
      event.preventDefault();
      void fetch(`/api/code-space/runs/${encodeURIComponent(runId)}/background`, { method: 'POST' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isRunning, session?.runCursor?.runId, paneActive]);
  // Only offered where they work: /review is a message of its own, and /goal stands among the commands in front, once.
  const alone = !/\s/.test(prompt.trim());
  const goalTaken = /^\s*(?:\/\S+\s+)*\/goal\s/.test(prompt);
  const offeredCommands = useMemo(
    () => slashCommands.filter((command) => (command === REVIEW_COMMAND || command === BEST_COMMAND ? slash?.leading && alone : command === GOAL_COMMAND ? slash?.leading && !goalTaken : command === IMPROVE_COMMAND ? slash?.leading : command.origin === 'app' ? slash?.leading && alone : true)),
    [slash?.leading, alone, goalTaken, slashCommands],
  );
  const showSlashPicker = slash !== null && !slashDismissed && slashLoaded && (filterCommands(offeredCommands, slash.query, slash.leading).length > 0 || (slash.query === '' && slash.leading));
  const commandNames = useMemo(() => slashCommands.map((command) => command.name), [slashCommands]);

  const hasSlash = slash !== null || prompt.includes('/');
  // Load the project's commands once per root, the first time a slash is typed.
  const loadCommands = useCallback(() => {
    if (!projectRootPath) return;
    slashRootRequested.current = projectRootPath;
    void fetchCommands(projectRootPath).then((outcome) => {
      // The app's own commands work also when the project's could not be read.
      const theirs = outcome.ok ? outcome.commands.filter((command) => command.name !== GOAL_COMMAND.name && command.name !== REVIEW_COMMAND.name && command.name !== BEST_COMMAND.name && command.name !== IMPROVE_COMMAND.name) : [];
      const taken = new Set(theirs.filter((command) => command.origin !== 'skill').map((command) => command.name));
      const own = APP_COMMANDS.filter((command) => !taken.has(command.name));
      const names = new Set<string>(own.map((command) => command.name));
      setSlashCatalog({ rootPath: projectRootPath, commands: [GOAL_COMMAND, REVIEW_COMMAND, BEST_COMMAND, IMPROVE_COMMAND, ...own, ...theirs.filter((command) => !names.has(command.name))] });
    });
  }, [projectRootPath]);
  useEffect(() => {
    if (hasSlash && slashRootRequested.current !== projectRootPath) loadCommands();
  }, [hasSlash, projectRootPath, loadCommands]);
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
  // A mark on a run's last reply lives on the run, shared with the phone. Other replies keep the mark in this browser.
  const replyMarks = useReplyMarks(session?.messages ?? [], (messageId) => onRateReply?.(messageId, null));
  const turns = useMemo(() => {
    const items = agentTimeline.map((item) => ({ id: item.id, said: item.kind === 'user_prompt' ? 'person' as const : item.kind === 'assistant_text' ? 'agent' as const : 'other' as const, text: item.kind === 'assistant_text' ? item.content : undefined }));
    return { asides: longAsides(items), answers: answersOf(items) };
  }, [agentTimeline]);

  // New content is followed only while the reader is at the end; someone reading further up is never pulled away.
  const chatRef = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const atEndRef = useRef(true);
  const lastLook = useRef({ top: 0, height: 0, view: 0 });
  const noteScroll = () => {
    const box = chatRef.current;
    if (!box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    // The reader leaves the end only by scrolling up. When the sizes changed since the last look, it was the page that moved.
    const last = lastLook.current;
    const sizeChanged = last.height !== box.scrollHeight || last.view !== box.clientHeight;
    if (near || (!sizeChanged && box.scrollTop < last.top)) atEndRef.current = near;
    lastLook.current = { top: box.scrollTop, height: box.scrollHeight, view: box.clientHeight };
    setAtEnd(atEndRef.current);
  };
  const goToEnd = (behavior: ScrollBehavior) => chatEndRef.current?.scrollIntoView({ behavior, block: 'end' });
  useEffect(() => {
    atEndRef.current = true;
    setAtEnd(true);
    goToEnd('instant');
  }, [session?.id]);
  // Watching the sizes covers everything that moves the end: new text, pictures and code that render late, and a question
  // card opening below. It is not a dependency list to keep in step.
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!chatRef.current || !contentRef.current) return;
    const watch = new ResizeObserver(() => atEndRef.current && goToEnd('instant'));
    watch.observe(chatRef.current);
    watch.observe(contentRef.current);
    return () => watch.disconnect();
  }, []);

  // An inserted draft (Undo, Ask) is for one conversation. The workspace only passes it to that conversation's pane, and it is
  // cleared once applied, so switching panes never writes it again.
  useEffect(() => {
    if (draftPrompt == null) return;
    setPrompt(draftPrompt);
    setPromptMentions([]);
    onDraftApplied?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPrompt, draftPromptVersion]);
  useEffect(() => {
    if (openDialog?.which === 'rules') setRulesOpen(true);
    if (openDialog?.which === 'servers') setToolServersOpen(true);
  }, [openDialog]);

  // Clear the composer straight away (feels instant) but put the draft back if the server refuses
  // the steer, so a failed send never silently loses what the user typed.
  // onSent runs only once the run has taken the message, so points in the box are cleared only when they were sent.
  const sendSteer = (value: string, mentions: SelectedMention[], mode: 'queue' | 'steer' = 'queue', onSent?: () => void) => {
    if (!onSteer) return;
    setSteerError(null);
    setSteerWaiting(false);
    setPrompt('');
    setPromptMentions([]);
    void Promise.resolve(onSteer(value, mode))
      .then((outcome) => {
        if (outcome && !outcome.ok) throw new Error(outcome.error || 'The run did not accept the message.');
        onSent?.();
        if (outcome?.waitingForApproval) setSteerWaiting(true);
      })
      .catch((err) => {
        setPrompt((current) => (current ? current : value));
        setPromptMentions((current) => (current.length ? current : mentions));
        setSteerError(err instanceof Error ? err.message : String(err));
      });
  };

  // /best: the same task on several tries, the evidence chooses. Starts beside the conversation, like a review.
  const bestAsked = useRef<string | null>(null);
  const runBest = async (request: { tries: number; task: string }, root: string) => {
    setPrompt('');
    setPromptMentions([]);
    setReviewNotice({ text: 'Starting the tries…' });
    const started = await startBestTries({ projectRoot: root, projectName: root.split('/').filter(Boolean).pop() ?? root, task: request.task, tries: request.tries });
    if (started.ok) setReviewNotice({ text: `Trying ${request.tries} ways. The best one is kept when they finish and it passes.`, done: true });
    else setReviewNotice({ text: started.error, failed: true });
  };

  // A review runs beside the conversation, so it can start while the agent is working.
  const runReview = async (request: ReviewRequest, root: string) => {
    setPrompt('');
    setPromptMentions([]);
    setReviewNotice({ text: 'Starting the review…' });
    const { provider } = useDiagramStore.getState();
    const started = await startReview({
      projectRoot: root,
      projectName: root.split('/').filter(Boolean).pop() ?? root,
      source: reviewSourceOf(request),
      ...(request.focus ? { focus: request.focus } : {}),
      ...(request.fix ? { fix: true as const } : {}),
      ...(session?.id ? { sessionId: session.id } : {}),
      // The conversation's own approval setting, so a fix from this review runs the way the conversation does.
      autonomy: executionPolicy === 'auto' ? 'auto_safe_tools' : 'suggest_only',
      model: {
        providerId: provider.provider,
        model: provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider),
        apiKey: provider.apiKey || getApiKey(provider.provider) || undefined,
        endpoint: provider.endpoint?.trim() || undefined,
      },
    });
    if (started.ok && session?.id) markConversationReviewed(session.id);
    setReviewNotice(started.ok ? { text: 'The review is running.', done: true } : { text: started.error });
  };

  // `/security-audit`: the same as a review, a background audit of the project or of the folders named in it.
  const runAudit = async (scope: string[], root: string) => {
    setPrompt('');
    setPromptMentions([]);
    setReviewNotice({ text: 'Starting the audit…' });
    const { provider } = useDiagramStore.getState();
    const started = await startAudit({
      projectRoot: root,
      projectName: root.split('/').filter(Boolean).pop() ?? root,
      scope,
      model: {
        providerId: provider.provider,
        model: provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider),
        apiKey: provider.apiKey || getApiKey(provider.provider) || undefined,
        endpoint: provider.endpoint?.trim() || undefined,
      },
    });
    if (started.ok && session?.id) markConversationReviewed(session.id);
    setReviewNotice(started.ok ? { text: 'The audit is running. Its report is in Reviews.', done: true } : { text: started.error });
  };

  const messageReferences = useMemo(() => ({ commands: commandNames, servers: [...new Set(serverResources.map((resource) => resource.server))] }), [commandNames, serverResources]);
  const openMentionedFile = (mention: SelectedMention) => {
    window.dispatchEvent(new CustomEvent('code-space:open-plan-file', { detail: { filePath: mention.relativePath } }));
  };
  const openReference = (kind: 'command' | 'tool') => {
    if (kind === 'command') setCommandDialog('skills');
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    send(prompt, promptMentions);
  };

  /** Does what an app command says. Nothing of it reaches the agent, except the three that are requests in short form. */
  const runAppCommand = (name: AppCommandName, rest: string) => {
    const say = (text: string) => setReviewNotice({ text });
    const conversation = session && projectRootPath ? { sessionId: session.id, projectRoot: projectRootPath, runId: session.runCursor?.runId } : null;
    const request = (text: string) => (isRunning && onSteer ? sendSteer(text, []) : onSubmitPrompt(text, []));
    setPrompt('');
    setPromptMentions([]);
    setSlash(null);
    setReviewNotice(null);
    switch (name) {
      case 'btw':
        if (!session?.runCursor?.runId || !projectRootPath) return say('There is nothing to ask about yet. Send a message first.');
        return setSideAsked({ text: rest, at: Date.now() });
      case 'tasks':
        return onShowTasks?.();
      case 'agents':
        return setCommandDialog('agents');
      case 'hooks':
        return projectRootPath ? setCommandDialog('hooks') : say('Open a folder first.');
      case 'status':
        return setCommandDialog('status');
      case 'sandbox':
        return setCommandDialog('sandbox');
      case 'keybindings':
        return setCommandDialog('keybindings');
      case 'debug':
        return setCommandDialog('debug');
      case 'eval-review':
        return projectRootPath ? setCommandDialog('eval-review') : say('Open a folder first.');
      case 'doctor':
        return setCommandDialog('doctor');
      case 'subtask':
        if (!rest) return say('Say what the helper should do: /subtask check that every link in the README works');
        onShowTasks?.();
        return request(subtaskRequest(rest));
      case 'compact':
        if (!conversation) return say('There is nothing to shorten yet.');
        say('Shortening the conversation…');
        void compactConversation(conversation, rest).then(say, (error: Error) => say(error.message));
        return;
      case 'context':
      case 'usage':
        return setCommandDialog('usage');
      case 'recap':
        return setCommandDialog('recap');
      case 'help':
      case 'skills':
        // Skills may have been added or removed since the list was read.
        loadCommands();
        return setCommandDialog(name);
      case 'clear':
        return onNewSession?.();
      case 'resume':
        return conversations?.().length ? setCommandDialog('resume') : say('There is no other conversation yet.');
      case 'rename':
        if (!session) return say('There is no conversation to name yet.');
        if (rest) return onFinishRename ? onFinishRename(session, rest) : say('This conversation cannot be named here.');
        return onRenameSession(session);
      case 'branch': {
        const from = session && [...session.messages].reverse().find((message) => planBranch(session, message.id).ok);
        return from && onBranchFromMessage ? onBranchFromMessage(from.id, rest || undefined) : say('There is no finished reply to branch from yet.');
      }
      case 'rewind':
        if (isRunning) return say('Stop the agent first, then go back.');
        return session?.messages.some((message) => message.role === 'user') ? setCommandDialog('rewind') : say('There is no message to go back to yet.');
      case 'export': {
        if (!session?.messages.length) return say('There is nothing to save yet.');
        const json = /\.json$/i.test(rest) || /^json$/i.test(rest);
        const title = /^json$/i.test(rest) ? session.title : rest.replace(/\.(md|json)$/i, '') || session.title;
        return json
          ? downloadTextFile(conversationJson(session.title, session.messages), conversationFileName(title, 'json'), 'application/json;charset=utf-8')
          : downloadTextFile(conversationMarkdown(session.title, session.messages), conversationFileName(title), 'text/markdown;charset=utf-8');
      }
      case 'copy': {
        const answers = (session?.messages ?? []).filter((message) => message.role === 'assistant' && message.content.trim());
        const back = /^\d+$/.test(rest) ? Math.max(1, Number(rest)) : 1;
        const last = answers.at(-back);
        if (!last) return say(answers.length ? `There are only ${answers.length} answers here.` : 'There is no answer to copy yet.');
        void navigator.clipboard.writeText(renderMessageText(last)).then(() => say(back === 1 ? 'Copied the last answer.' : `Copied answer ${back} from the end.`), () => say('The browser did not allow copying.'));
        return;
      }
      case 'diff':
        return onShowChanges?.();
      case 'plan':
        if (isRunning) return say('The mode can be changed once the agent has finished.');
        onAgentModeChange('plan');
        return rest ? onSubmitPrompt(rest, [], { modeOverride: 'plan' }) : say('Plan mode is on. Say what to plan.');
      case 'init':
        return projectRootPath ? request(INIT_REQUEST) : say('Open a folder first.');
      case 'memory':
        return onShowDetails?.();
      case 'cd': {
        if (!projectRootPath) return say('Open a folder first.');
        if (!rest) return say('Name the worktree or the folder this run left: /cd <id or folder>');
        return request(cdRequest(rest));
      }
      case 'add-dir': {
        if (!session?.id || !projectRootPath) return say('Open a folder first.');
        if (!rest) return say('Name the folder: /add-dir <path>');
        say('Adding the folder…');
        void fetch(`/api/code-space/sessions/${encodeURIComponent(session.id)}/dirs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: projectRootPath, path: rest }) })
          .then(async (answer) => {
            const body = await answer.json().catch(() => null) as { said?: string; error?: string } | null;
            say(answer.ok ? (body?.said ?? 'Folder added.') : (body?.error ?? 'That folder could not be added. Check that it still exists, then try again.'));
          }, () => say('That folder could not be added. Check that it still exists, then try again.'));
        return;
      }
      case 'model':
        // The list of models itself, as when the control under the message box is pressed.
        return document.querySelector<HTMLButtonElement>('[data-model-picker]')?.click() ?? onOpenModelConfig();
      case 'thinking': {
        const word = rest.toLowerCase();
        if (word && word !== 'on' && word !== 'off') return say('Use /thinking on or /thinking off.');
        if (isRunning) return say('Thinking can be changed once the agent has finished.');
        const on = word ? word === 'on' : effort === 'off';
        onThinkingChange(on);
        return say(on ? 'Thinking is on. Replies take longer, and some models have no such mode.' : 'Thinking is off.');
      }
      case 'effort': {
        const word = rest.toLowerCase();
        if (isRunning) return say('Effort can be changed once the agent has finished.');
        if (!word) return effortChoices.length ? setCommandDialog('effort') : say('This model has no effort setting.');
        const level = asEffortLevel(word);
        if (!level) return say('Use /effort off, /effort low, /effort medium or /effort high.');
        const fit = fitEffort(level, effortChoices);
        if (!fit) return say('This model has no effort setting.');
        onEffortChange(fit);
        return say(fit === level ? `Effort is ${EFFORT_LABELS[fit]}.` : `This model has no ${EFFORT_LABELS[level]} setting, so it runs at ${EFFORT_LABELS[fit]}.`);
      }
      case 'permissions':
        return projectRootPath ? setRulesOpen(true) : say('Open a folder first.');
      case 'mcp':
        return projectRootPath ? setToolServersOpen(true) : say('Open a folder first.');
      case 'schedule':
        return onNavigate?.('/runs');
      case 'config':
        return onNavigate?.('/settings');
      case 'loop': {
        const looped = loopRequest(rest);
        return looped ? request(looped) : say('Say what to repeat: /loop 5m check whether the deploy is live');
      }
      case 'simplify':
        return projectRootPath ? request(simplifyRequest(rest)) : say('Open a folder first.');
      case 'stop':
        return isRunning ? askStop() : say('The agent is not working.');
    }
  };
  /** A name the project or the person gave a command of their own keeps its meaning. */
  const ownCommandNames = slashCommands.filter((command) => command.origin === 'project' || command.origin === 'user').map((command) => command.name);

  /** The model, as a number goal's proposal asks for it. */
  const improveProviderInfo = (): ImproveProvider => {
    const { provider } = useDiagramStore.getState();
    return { providerId: provider.provider, model: provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider), apiKey: provider.apiKey || getApiKey(provider.provider) || '' };
  };
  /**
   * /improve <sentence>: the card at once, with "Working out the measure...". The answer fills the fields the person has not typed into.
   * The box is emptied as for any sent command; closing the card puts the sentence back.
   */
  const runImproveCommand = (sentence: string) => {
    if (!projectRootPath || !session?.id) return setReviewNotice({ text: 'Open a folder to improve a number.' });
    const root = projectRootPath;
    const name = root.split('/').filter(Boolean).pop() ?? root;
    const sessionId = session.id;
    const providerInfo = improveProviderInfo();
    const requestId = ++improveRequests.current;
    const blank = (text: string, reason: string): ImproveCardProposal => ({ sentence: text, settings: { command: '', rule: { kind: 'line', pattern: '' }, direction: 'lower' }, reason });
    const open = (card: ImproveCardProposal, pending: boolean) => setImproveCard({ card, root, name, sessionId, provider: providerInfo, requestId, pending });
    setPrompt('');
    setPromptMentions([]);
    setSlash(null);
    if (!sentence) return open(blank('', 'Say which number to improve, or fill in the card.'), false);
    open(blank(sentence, 'Working out the measure...'), true);
    void proposeImproveCard(sentence, providerInfo).then(({ card, unreachable }) => {
      // A card closed, or replaced by a newer /improve, takes no answer.
      setImproveCard((current) => {
        if (!current || current.requestId !== requestId) return current;
        const next = card ?? blank(sentence, unreachable ? 'The model cannot be reached, so no card was made. Fill in the card, or send the sentence as a message.' : 'No number to improve was found in that sentence. Fill in the card, or send the sentence as a message.');
        return { ...current, card: next, pending: false };
      });
    });
  };
  const closeImproveCard = () => {
    const sentence = improveCard?.card.sentence ?? '';
    setImproveCard(null);
    if (sentence) setPrompt((current) => (current.trim() ? current : sentence));
  };

  /** The one way out of the message box, for Enter and for the button. */
  const send = (text: string, mentions: SelectedMention[], now = false) => {
    const value = text.trim();
    if (!value && !pointing.items.length) return;
    const improve = parseImproveCommand(value);
    if (improve) return runImproveCommand(improve.sentence);
    const app = parseAppCommand(value, ownCommandNames);
    if (app) return runAppCommand(app.name, app.rest);
    const audit = parseAuditCommand(value);
    if (audit) {
      if ('error' in audit) setReviewNotice({ text: audit.error });
      else if (projectRootPath) void runAudit(audit.scope, projectRootPath);
      return;
    }
    const review = parseReviewCommand(value);
    if (review && projectRootPath) {
      void runReview(review, projectRootPath);
      return;
    }
    const best = parseBestCommand(value);
    if (best && projectRootPath) {
      // Asked once with the cost; the same line sent again starts it.
      if ('error' in best) return setReviewNotice({ text: best.error });
      if (bestAsked.current !== value) {
        bestAsked.current = value;
        return setReviewNotice({ text: `${bestCostLine(best.tries)} Send it again to start.` });
      }
      bestAsked.current = null;
      void runBest(best, projectRootPath);
      return;
    }
    if (isRunning && onSteer) {
      // A steer carries words only: points with a picture wait in the box for the next message.
      const steer = pointing.steerText(withLineNotes(value));
      if (!steer.trim()) return;
      sendSteer(steer, mentions, now ? 'steer' : 'queue', pointing.clearSteered);
      return;
    }
    if (isRunning) return;
    // With no folder open there is nothing to run in. Keep the text in the box; the line above the box says what to do.
    if (!projectRootPath) return;
    // A line an app view left for the model goes with this message, framed as the card's text; the person's own words stay as typed.
    const promptText = pointing.text(withLineNotes(value));
    const cardBlock = takeCardBlock(session?.id ?? NEW_CONVERSATION);
    onSubmitPrompt(promptText, mentions, { ...(cardBlock ? { agentPrompt: `${cardBlock}\n\n${promptText}` } : {}), images: [...pictures.toRequest(), ...pointing.images(pictures.items.length)], files: documents.toRequest(), ownCopy: projectBar?.ownCopy?.on, ...(projectBar?.ownCopy?.on && projectBar.ownCopy.from ? { copyFrom: projectBar.ownCopy.from } : {}) });
    pictures.clear();
    pointing.clear();
    documents.clear();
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

  // Sends the plan back with comments: the run revises this version and the new one replaces it as the current plan.
  const handleRevisePlan = (request: { basePlanPath: string; comments: string; stepIndex?: number; stepTitle?: string }) => {
    const about = request.stepTitle ? ` (step: ${request.stepTitle})` : '';
    onSubmitPrompt(`Revise the plan${about}: ${request.comments}`, [], { modeOverride: 'plan', planRevision: request });
  };

  const handleCopyPrompt = async (message: CodeSpaceMessage) => {
    const text = renderMessageText(message);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMessageId(message.id);
      window.setTimeout(() => setCopiedMessageId((current) => (current === message.id ? null : current)), 1400);
    } catch {
      setCopiedMessageId(null);
      setReviewNotice({ text: 'Could not copy. Select the text and copy it yourself.', failed: true });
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
          {item.files && <div className="mb-1.5"><AttachedFiles files={item.files} route="/api/code-space/attachment" /></div>}
          <div className="ml-auto w-fit max-w-[85%] break-words rounded-2xl rounded-br-md bg-ink-800 px-4 py-2.5 text-ink-100">
            <LongText>
              <MarkdownRenderer
                markdown={readableAnswers(item.content)}
                className="text-inherit"
                contentClassName="text-[15px] leading-6"
                componentsOverride={{ ...COMPACT_MARKDOWN_COMPONENTS, p: UserParagraph, a: ({ children, href = '' }) => renderMessageLink(children, href, openMentionedFile) }}
                references={messageReferences}
                asTyped
                onReference={openReference}
              />
            </LongText>
          </div>
          {item.notSent && (
            <div role="status" className="mt-1 flex flex-wrap items-center justify-end gap-2 text-[13px] text-warn">
              <span>{item.notSentReason === 'offline' ? 'You are offline. Your message is kept.' : 'Codoptic could not be reached. Your message is kept.'}</span>
              <button type="button" disabled={isRunning || !onRetryNotSent} onClick={() => onRetryNotSent?.(item.messageId)} className="inline-flex min-h-9 items-center rounded-lg border border-ink-600 px-3 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Retry</button>
            </div>
          )}
          <div className="mt-0.5 flex justify-end">
            <IconButton icon={copiedMessageId === item.messageId ? Check : Copy} label="Copy prompt" tip={copiedMessageId === item.messageId ? 'Copied' : 'Copy'} size="sm" onClick={() => void handleCopyPrompt(syntheticMessage)} />
            <IconButton icon={Undo2} label="Edit this message" tip="Edit and start again from here" size="sm" disabled={isRunning} onClick={() => onEditPrompt(item.messageId)} />
            {session && projectRootPath && (
              <>
                <IconButton icon={Minimize2} label="Shorten up to here" tip="Shorten up to here" size="sm" disabled={isRunning} onClick={() => setShorten({ side: 'upTo', role: 'user', text: session.messages.find((message) => message.id === item.messageId)?.content ?? item.content })} />
                <IconButton icon={FoldVertical} label="Shorten from here" tip="Shorten from here" size="sm" disabled={isRunning} onClick={() => setShorten({ side: 'from', role: 'user', text: session.messages.find((message) => message.id === item.messageId)?.content ?? item.content })} />
              </>
            )}
            {onBranchFromMessage && session && (
              <BranchButton session={session} messageId={item.messageId} onBranch={onBranchFromMessage} />
            )}
          </div>
        </div>
      );
    }

    if (item.kind === 'assistant_text') {
      const text = (
        <MarkdownRenderer
          key={item.id}
          markdown={item.content}
          className="min-w-0 max-w-full overflow-hidden text-ink-200"
          contentClassName="break-words font-sans text-[15px] font-normal leading-6 [&>*+*]:mt-2.5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
          componentsOverride={{ ...COMPACT_MARKDOWN_COMPONENTS, a: ({ children, href = '' }) => renderMessageLink(children, href) }}
        />
      );
      if (turns.asides.has(item.id)) return <FoldedAside key={item.id}>{text}</FoldedAside>;
      // Only the last reply of a turn can start a branch; the button appears for that one alone.
      const canBranch = Boolean(onBranchFromMessage && session && item.messageId && planBranch(session, item.messageId).ok);
      if (!session || !projectRootPath) return text;
      const actions = (
        <>
        <IconButton icon={Minimize2} label="Shorten up to here" tip="Shorten up to here" size="sm" disabled={isRunning} onClick={() => setShorten({ side: 'upTo', role: 'assistant', text: item.content })} />
        <IconButton icon={FoldVertical} label="Shorten from here" tip="Shorten from here" size="sm" disabled={isRunning} onClick={() => setShorten({ side: 'from', role: 'assistant', text: item.content })} />
        {canBranch && onBranchFromMessage && item.messageId && <BranchButton session={session} messageId={item.messageId} onBranch={onBranchFromMessage} />}
        </>
      );
      return (
        <div key={item.id} className="group">
          {text}
          {!isRunning && item.messageId && onRateReply && turns.answers.has(item.id) ? (
            <ReplyRating
              mark={replyMarks.serverMarked(item.messageId) ? replyMarks.markOf(item.messageId) : session.messages.find((message) => message.id === item.messageId)?.metadata?.feedback}
              onRate={(rating, reason) => {
                const messageId = item.messageId!;
                const feedback = rating ? { rating, ...(reason ? { reason } : {}), at: Date.now() } : null;
                if (replyMarks.serverMarked(messageId)) void replyMarks.rate(messageId, feedback);
                else onRateReply(messageId, feedback);
              }}
              onKeep={async (reason) => {
                const response = await fetch('/api/code-space/learning', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rootPath: projectRootPath, runId: session.messages.find((message) => message.id === item.messageId)?.metadata?.runId ?? session.id, reason }) }).catch(() => null);
                return response?.ok ? 'Sent to Learning. Nothing is kept until you approve it there.' : 'That could not be sent. Try again.';
              }}
            >
              {actions}
            </ReplyRating>
          ) : (
            <div className="-ml-2 mt-0.5 flex transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">{actions}</div>
          )}
        </div>
      );
    }

    if (item.kind === 'tool_group') {
      return <ToolGroup key={item.id} item={item} rootPath={projectRootPath} conversation={session?.id ?? NEW_CONVERSATION} onOpenFile={onOpenDiffFile} onUndo={(token) => undoProjectMemoryChange(projectRootPath ?? '', token)} onPictureChange={changeWithPicture} onPictureUse={usePicture} />;
    }

    if (item.kind === 'app_action') {
      return <AppActionCard key={item.id} title={item.title} detail={item.detail} action={item.action} status={item.status} />;
    }

    if (item.kind === 'improve_card') {
      if (!projectRootPath || !session?.id) return null;
      const root = projectRootPath;
      return (
        <div key={item.id} className="my-3">
          <ImproveCard
            card={{ sentence: '', settings: item.settings, reason: item.reason }}
            projectRoot={root}
            projectName={root.split('/').filter(Boolean).pop() ?? root}
            sessionId={session.id}
            provider={improveProviderInfo()}
            onStarted={() => setImproveTick((tick) => tick + 1)}
          />
        </div>
      );
    }

    if (item.kind === 'run_details') {
      return <RunDetails key={item.id} item={item} />;
    }

    if (item.kind === 'status_summary') {
      const tone =
        item.status === 'error'
          ? 'text-danger'
          : item.status === 'warning'
            ? 'text-warn'
            : item.status === 'success'
              ? 'text-accent-cool'
              : 'text-ink-400';
      return (
        <div key={item.id} className={`min-w-0 max-w-full break-words font-sans text-[13px] font-medium leading-5 ${tone}`}>
          {item.text}
        </div>
      );
    }

    if (item.kind === 'patch_card') {
      const isPending = item.status === 'pending';
      const name = item.filePath.split('/').pop();
      return (
        <section key={item.id} aria-label={`Change to ${item.filePath}`} className="overflow-hidden rounded-xl border border-ink-700 bg-ink-900">
          <header className="flex items-center gap-2 py-1 pl-3 pr-1.5 text-[13px]">
            <FilePen size={16} aria-hidden className="shrink-0 text-accent-warm" />
            <button type="button" onClick={() => onOpenDiffFile?.(item.filePath)} title={item.filePath} className="ui-row min-w-0 truncate text-left font-mono text-ink-100 hover:text-accent">
              {name}
            </button>
            <span className="sr-only">{item.title}</span>
            <span className="tabular-nums text-accent-cool">+{item.added}</span>
            <span className="tabular-nums text-danger">-{item.removed}</span>
            <span className="ml-auto flex items-center">
              {/* While the Keep these changes card is on screen it is the one place to keep or undo the run's changes; the per-file controls stay in the Changes panel. */}
              {isPending && executionPolicy !== 'auto' && !diffConfirmation ? (
                <>
                  <IconButton icon={Undo2} label={`Undo the change to ${name}`} tip="Undo this change" tone="stop" size="sm" onClick={() => onRejectDiff(item.diffId)} />
                  <IconButton icon={Check} label={`Keep the change to ${name}`} tip="Keep this change" tone="good" size="sm" onClick={() => onAcceptDiff(item.diffId)} />
                </>
              ) : isPending && diffConfirmation ? null : (
                <span className="px-1.5 text-ink-400">{PATCH_WORD[item.status] ?? item.status}</span>
              )}
            </span>
          </header>
          {item.explanation ? <p className="px-3 pb-2 text-[13px] leading-5 text-ink-400">{item.explanation}</p> : null}
          {isPending && (
            <details className="group/diff border-t border-ink-700">
              <summary className="ui-row cursor-pointer px-3 py-1.5 text-[13px] text-ink-400 hover:text-ink-100">Show the change</summary>
              <div className="max-h-80 overflow-y-auto bg-ink-950"><DiffView diff={item.diff} name={item.filePath} /></div>
            </details>
          )}
        </section>
      );
    }

    if (item.kind === 'file_group') {
      return (
        <button
          key={item.id}
          type="button"
          onClick={() => item.files[0] && onOpenDiffFile?.(item.files[0])}
          className="inline-flex items-center gap-2 rounded-lg px-1 text-[13px] leading-5 text-ink-400 hover:text-ink-200"
          title={item.files.join('\n')}
        >
          <ChevronRight size={16} aria-hidden />
          {item.count === 1 ? '1 file' : `${item.count} files`}
        </button>
      );
    }

    if (item.kind === 'review_gate') {
      // The card above the composer already asks about these changes.
      if (diffConfirmation && onDiffDecision) return null;
      return (
        <div key={item.id}>
          <IconButton icon={FileDiff} label="Review changes" tip="Review changes" tone="go" onClick={() => (onShowChanges ? onShowChanges() : pendingDiffs[0] && onOpenDiffFile?.(pendingDiffs[0].filePath))} />
        </div>
      );
    }

    if (item.kind === 'evidence_group') return <BrowserEvidenceGroup key={item.id} items={item.items} />;
    // Always inside a group.
    if (item.kind === 'evidence') return null;

    if (item.kind === 'validation_summary') {
      return <CheckLine key={item.id} status={item.status} command={item.command} output={item.output} at={item.createdAt} />;
    }

    if (item.kind === 'workflow_run') {
      return <WorkflowRunCard key={item.id} run={item.run} projectRoot={projectRootPath} refreshKey={agentTimeline.length} disabled={isRunning} onStop={askStop} onSend={(text, shownAs) => onSubmitPrompt(text, [], shownAs ? { shownAs } : undefined)} />;
    }

    return (
      <div key={item.id} className="min-w-0 max-w-full overflow-hidden break-words rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-[13px] leading-5 text-danger">
        {item.text}
        {item.ownCopyPrompt && onSubmitPrompt && (
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={isRunning} onClick={() => onSubmitPrompt(item.ownCopyPrompt ?? '', [], { ownCopy: true })} className="ui-row inline-flex min-h-11 items-center rounded-lg border border-accent bg-accent/10 px-3 text-[13px] font-medium text-ink-100 hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              Run it in its own copy
            </button>
          </div>
        )}
      </div>
    );
  };

  const canExport = Boolean(session?.messages.length);
  const decisions = pendingApprovals.length > 0 || hasClarifyingQuestions || Boolean(diffConfirmation && onDiffDecision);
  // The stop dialog's time ticks while it is open, instead of showing the time when the render happened.
  const stopClock = useNow(stopAsked && isRunning);
  // Suggested next messages belong to the newest finished reply. They go once the person types or sends, or a run starts.
  const lastReply = session?.messages.at(-1);
  const followUpsId = lastReply?.role === 'assistant' ? lastReply.id : null;
  const followUpsShown = !isRunning && followUpsId && lastReply?.metadata?.followUps?.length && spentFollowUps !== followUpsId ? lastReply.metadata.followUps : null;
  const spendFollowUps = () => setSpentFollowUps(followUpsId);

  // C17: a comparison of an agent or skill uses the model a run here would use (the same settings as the review start).
  const providerNow = useDiagramStore.getState().provider;
  const evalModel = {
    providerId: providerNow.provider,
    model: providerNow.customModel?.trim() || providerNow.model || getProviderDefaultModel(providerNow.provider),
    apiKey: providerNow.apiKey || getApiKey(providerNow.provider) || undefined,
    endpoint: providerNow.endpoint?.trim() || undefined,
  };
  // The finished run the examples panels can save as an example: the conversation's last run, once it has ended.
  const lastFinishedRun = !isRunning && session?.runCursor ? { runId: session.runCursor.runId, request: [...(session.messages ?? [])].reverse().find((message) => message.role === 'user')?.content ?? '' } : null;
  return (
    <div {...drop.handlers} ref={panelRoot} data-agent-panel className="relative flex h-full min-w-0 flex-col bg-ink-950 text-sm text-ink-100">
      <DropCover over={drop.over} label="Drop files or pictures to attach" />
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-ink-700 bg-ink-900 px-1.5">
        {onShowSessions && <IconButton icon={PanelLeftOpen} label="Show conversations" shortcut="⌘B" side="bottom" onClick={onShowSessions} />}
        {onOpenBeside && (
          <Menu
            label="Open beside"
            width={280}
            align="start"
            items={[
              { id: 'new', label: 'New chat', hint: 'Starts an empty one in this project', onSelect: () => onOpenBeside(null) },
              ...(conversations?.() ?? []).filter((item) => item.id !== session?.id).slice(0, 5).map((item) => ({ id: item.id, label: item.title || 'Untitled conversation', hint: item.project || undefined, onSelect: () => onOpenBeside(item.id) })),
            ]}
            trigger={(menu) => <IconButton {...menu} icon={Columns2} label="Open a conversation beside this one" side="bottom" />}
          />
        )}
        <h1 className="flex min-w-0 flex-1 text-sm font-semibold text-ink-100">
          {session && renamingId === session.id && onFinishRename ? (
            <RenameField label="Conversation name" value={session.title} className="max-w-xs" onDone={(title) => onFinishRename(session, title)} />
          ) : session && onRenameSession ? (
            <button type="button" title={`${session.title}. Double-click or F2 to rename`} onClick={() => onRenameSession(session)} className="ui-row min-h-8 min-w-0 truncate rounded-md px-1.5 text-left hover:bg-ink-800">{session.title}</button>
          ) :  <span className="truncate px-1.5">{activeProjectName ?? 'Code'}</span>}
          {session?.copyBranch && <span title={`Own copy on branch ${session.copyBranch}`} className="ml-1 inline-flex min-w-0 shrink items-center gap-1 text-[13px] font-normal text-ink-400"><GitBranch size={16} aria-hidden className="shrink-0 text-accent-cool" /><span className="truncate">{session.copyBranch}</span></span>}
        </h1>
        <Menu
          label="Conversation actions"
          width={270}
          items={[
            { id: 'model', label: 'Model and instructions', hint: shortModelName(providerSummary.slice(providerSummary.indexOf('/') + 1)), icon: Cpu, tone: 'go', onSelect: onOpenModelConfig },
            ...(projectRootPath ? [{ id: 'rules', label: 'Permission rules', hint: 'What the agent may do without asking', icon: ShieldCheck, tone: 'good' as const, onSelect: () => setRulesOpen(true) }] : []),
            ...(projectRootPath ? [{ id: 'tool-servers', label: 'Tool servers', hint: 'Sign in, and see what each server offers', icon: Plug, tone: 'go' as const, onSelect: () => setToolServersOpen(true) }] : []),
            ...(projectRootPath ? [{ id: 'skills', label: 'Skills', hint: 'What the agent has, and what Claude has to add', icon: BookOpen, tone: 'good' as const, onSelect: () => { loadCommands(); setCommandDialog('skills'); } }] : []),
            { id: 'agents', label: 'Helpers', hint: 'Named helpers you can start, and make or edit them', icon: Layers, tone: 'go' as const, onSelect: () => setCommandDialog('agents') },
            ...(visibleKnowledgeGraph && onOpenKnowledgeGraph ? [{ id: 'graph', label: 'Knowledge graph', hint: `${visibleKnowledgeGraph.nodeCount} files, ${visibleKnowledgeGraph.edgeCount} links`, icon: Share2, onSelect: onOpenKnowledgeGraph }] : []),
            { id: 'diagram', label: 'Draw this project as a diagram', icon: Workflow, disabled: !canGenerateDiagram || isRunning, onSelect: onGenerateDiagram },
            ...(session ? [{ id: 'rename', label: 'Rename conversation', icon: Pencil, tone: 'change' as const, separated: true, onSelect: () => onRenameSession(session) }] : []),
            { id: 'export', label: 'Export as Markdown', icon: Download, disabled: !canExport, onSelect: () => session && downloadTextFile(conversationMarkdown(session.title, session.messages), conversationFileName(session.title), 'text/markdown;charset=utf-8') },
          ]}
          trigger={(menu) => <IconButton {...menu} icon={Ellipsis} label="More" side="bottom" />}
        />
        {onShowTasks && taskCount.all > 0 && (
          <span className="relative">
            <IconButton icon={Layers} label={taskCount.running ? `Background tasks. ${taskCount.running} working` : `Background tasks. ${taskCount.all} finished`} tip={taskCount.running ? `${taskCount.running} working in the background` : 'Background tasks'} tone={taskCount.running ? 'change' : 'plain'} side="bottom" onClick={onShowTasks} />
            {taskCount.running > 0 && <span aria-hidden className="pointer-events-none absolute right-0 top-0 min-w-[18px] rounded-full bg-accent-warm px-1 text-center text-[13px] font-semibold leading-[18px] tabular-nums text-on-accent">{taskCount.running}</span>}
          </span>
        )}
        {onShowWork && (
          <span className="relative">
            <IconButton icon={PanelRightOpen} label={changeCount ? `Show changes, files and terminal. ${changeCount} changed` : 'Show changes, files and terminal'} shortcut="⌘I" tone={changeCount ? 'change' : 'plain'} side="bottom" onClick={onShowWork} />
            {changeCount > 0 && <span aria-hidden className="pointer-events-none absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full bg-accent-warm px-1 text-center text-[13px] font-semibold leading-[18px] tabular-nums text-on-accent">{changeCount}</span>}
          </span>
        )}
      </header>

      {session?.runInfo ? <RunHeader info={session.runInfo} running={isRunning} onOpenFile={onOpenMissionFile} /> : null}
      {improveCard ? (
        <div className="mx-auto w-full max-w-[780px] px-3 pt-2 sm:px-6">
          <ImproveCard
            key={improveCard.requestId}
            card={improveCard.card}
            pending={improveCard.pending}
            projectRoot={improveCard.root}
            projectName={improveCard.name}
            sessionId={improveCard.sessionId}
            provider={improveCard.provider}
            onClose={closeImproveCard}
            onStarted={() => {
              setImproveCard(null);
              setImproveTick((tick) => tick + 1);
            }}
            onSendNormal={() => {
              const sentence = improveCard.card.sentence;
              setImproveCard(null);
              send(sentence, []);
            }}
          />
        </div>
      ) : null}
      {session?.id ? (
        <div className="mx-auto w-full max-w-[780px] px-3 pt-2 sm:px-6">
          <ImproveGoal key={`${session.id}:${improveTick}`} sessionId={session.id} />
        </div>
      ) : null}
      <RequirementChecklist contract={session?.coverageLedger} />

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={chatRef} onScroll={noteScroll} className="min-h-0 flex-1 overflow-y-auto">
        <div ref={contentRef} className="mx-auto w-full max-w-[780px] px-3 py-5 sm:px-6">
          <MissionBoard runFeed={session?.runFeed} />
          {agentTimeline.length === 0 && loading ? (
            <p role="status" className="py-10 text-ink-400">Loading the conversation…</p>
          ) : agentTimeline.length === 0 ? (
            <div className="py-10">
              <p className="text-xl font-semibold text-ink-100">{projectRootPath ? `What should change in ${activeProjectName ?? 'this project'}?` : 'Open a folder to start'}</p>
              <p className="mt-2 max-w-md leading-6 text-ink-400">{projectRootPath ? 'Describe the result you want. The agent reads the project, makes the change, checks it, and shows you every edit.' : 'The agent works inside one project folder at a time.'}</p>
              {projectRootPath && (
                <div className="mt-6 space-y-4">
                  <FolderMergeBanner projectRoot={projectRootPath} running={isRunning} onSettled={projectBar?.onBranchSwitched} />
                  <MergeQueuePanel projectRoot={projectRootPath} />
                </div>
              )}
              {!projectRootPath && projectBar && (
                <div className="mt-5">
                  <Button icon={FolderInput} tone="go" filled onClick={projectBar.onOpenFolder}>Open a folder</Button>
                  {startFolders.length > 0 && onOpenStartFolder && (
                    <ul aria-label="Recent folders" className="mt-4 max-w-md">
                      {startFolders.slice(0, 8).map((folder) => (
                        <li key={folder.path}>
                          <button type="button" onClick={() => onOpenStartFolder(folder.path)} title={folder.path} className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left hover:bg-ink-800">
                            <Folder size={18} aria-hidden className="shrink-0 text-accent-warm" />
                            <span className="shrink-0 text-ink-100">{folder.name}</span>
                            <span className="min-w-0 truncate text-[13px] text-ink-400">{folder.conversation ? `Last: ${folder.conversation}` : 'No conversation yet'}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {projectBar.projects.filter((project) => !startFolders.some((folder) => folder.path === project.rootPath)).length > 0 && (
                    <ul aria-label="Your projects" className="mt-4 max-w-md">
                      {projectBar.projects.filter((project) => !startFolders.some((folder) => folder.path === project.rootPath)).slice(0, 5).map((project) => (
                        <li key={project.id}>
                          <button type="button" onClick={() => projectBar.onSelectProject(project.id)} className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left hover:bg-ink-800">
                            <Folder size={18} aria-hidden className="shrink-0 text-accent-warm" />
                            <span className="shrink-0 text-ink-100">{project.name}</span>
                            <span className="min-w-0 truncate text-[13px] text-ink-400">{project.rootPath}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="min-w-0 space-y-4">
              {session?.forkedFrom && (
                <BranchBanner
                  forkedFrom={session.forkedFrom}
                  originAvailable={sessions.some((item) => item.id === session.forkedFrom?.sessionId)}
                  onOpenOrigin={() => session.forkedFrom && onSelectSession(session.forkedFrom.sessionId)}
                />
              )}
              {agentTimeline.map((item, index) => (
                // Older rows are skipped by the browser until they scroll near, so a long conversation stays quick to draw.
                <div key={item.id} className={index < agentTimeline.length - RECENT_ROWS ? 'conversation-settled' : undefined}>
                  {renderTimelineItem(item)}
                </div>
              ))}
              {projectRootPath && session?.runCursor && <SaveRunAsWorkflow projectRoot={projectRootPath} runId={session.runCursor.runId} feed={session.runFeed} busy={isRunning} />}
              {projectRootPath && <FolderMergeBanner projectRoot={projectRootPath} running={isRunning} onSettled={projectBar?.onBranchSwitched} />}
              {projectRootPath && <MergeQueuePanel projectRoot={projectRootPath} />}
              {session?.copyBranch && !isRunning && projectRootPath && (
                <OwnCopyCard projectRoot={projectRootPath} sessionId={session.id} branch={session.copyBranch} problem={session.copyEnd?.problem} removed={session.copyEnd?.removed} />
              )}
              <PlanLink
                filePath={session?.planMarkdown?.filePath}
                disabled={isRunning}
                buildStatus={visiblePlanBuildStatus}
                onView={handleOpenPlanFile}
                onRun={handleBuildFromPlan}
              >
              {session?.planMarkdown && session.id && projectRootPath ? (
                <PlanRevisionPanel
                  sessionId={session.id}
                  projectRoot={projectRootPath}
                  planPath={session.planMarkdown.filePath}
                  planContent={session.planMarkdown.content}
                  disabled={isRunning}
                  onOpenPlanFile={handleOpenPlanFile}
                  onRequestRevision={handleRevisePlan}
                />
              ) : null}
              </PlanLink>
              {session?.toolCalls && projectRootPath ? <StudyCards toolCalls={session.toolCalls} projectRoot={projectRootPath} /> : null}
              {session?.runCursor?.runId && session.id && projectRootPath ? (
                <SideQuestionPanel runId={session.runCursor.runId} sessionId={session.id} projectRoot={projectRootPath} asked={sideAsked} />
              ) : null}
              {isRunning && (
                <div className="flex items-center gap-2 text-[13px] leading-5 text-ink-400">
                  <Loader2 size={16} aria-hidden className="animate-spin text-accent" />
                  <span>
                    {reconnecting
                      ? `Connection lost. Reconnecting (${reconnecting.attempt}/${reconnecting.max})…`
                      : offline
                        ? OFFLINE_RUNNING_TEXT
                        : session?.waitingForSlot
                        ? 'Approved. Waiting for a free run slot; the task continues when one opens.'
                        : reattached && !reattachNoted
                          ? 'Reconnected to the running task'
                          : takingAWhile && !reconnecting && !offline && !session?.waitingForSlot
                            ? 'The model is taking a while. You can stop it.'
                            : getWorkingLabel(agentMode)}
                  </span>
                  {session?.runInfo && <Elapsed since={session.runInfo.startedAt} />}
                </div>
              )}
              {!isRunning && session?.status === 'interrupted' && session.connectionLost && onReconnect && (
                <div className="flex items-center gap-2 font-sans text-[13px] font-medium leading-5 text-ink-400">
                  <span>Connection lost. The task may still be running.</span>
                  <IconButton icon={RefreshCw} tone="warn" label="Try again" tip="Reconnect to the task" onClick={onReconnect} />
                </div>
              )}
            </div>
          )}
          {showRunLimitNotice ? <ActiveRunsNotice /> : null}
          <div ref={chatEndRef} />
        </div>
        </div>
        {!atEnd && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-ink-700 bg-ink-900 shadow-lg">
            <IconButton icon={ArrowDown} label="Go to the latest" tone="go" onClick={() => goToEnd('smooth')} />
          </div>
        )}
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {describeRunStatus({ isRunning, reconnecting, offline, reattached: reattached && !reattachNoted, waitingForSlot: session?.waitingForSlot, sessionStatus: session?.status, takingAWhile })}
      </div>
      {decisions && (
        <div className="max-h-[60%] shrink-0 overflow-y-auto border-t border-ink-700 bg-ink-900">
          <div className="mx-auto w-full max-w-[780px] space-y-3 px-3 py-3 sm:px-6">
            <ToolApprovalCard approvals={pendingApprovals} onResolved={(toolCallId) => onApprovalResolved?.(toolCallId)} />
            {diffConfirmation && onDiffDecision && <ReviewGateCard review={diffConfirmation} onDecide={onDiffDecision} onShowChanges={() => onShowChanges?.()} />}
            {hasClarifyingQuestions && (
              <PlanClarificationPanel
                questions={session?.clarifyingQuestions ?? []}
                answers={session?.clarifyingQuestionAnswers ?? {}}
                onAnswersChange={onClarifyingAnswersChange}
                disabled={isRunning}
                onSubmitAnswers={onSubmitPrompt}
              />
            )}
          </div>
        </div>
      )}
      {steerError ? (
        <div role="alert" className="flex-shrink-0 border-t border-danger bg-ink-850 px-3 py-1.5 font-sans text-[13px] text-danger">
          {steerError}
        </div>
      ) : null}
      {steerWaiting && isRunning ? (
        <div role="status" aria-live="polite" data-testid="steer-waiting-note" className="flex-shrink-0 border-t border-ink-700 bg-ink-900 px-3 py-1.5 font-sans text-[13px] text-ink-400">
          The agent is waiting for your approval above. It reads your message as soon as you answer.
        </div>
      ) : null}
      {isRunning && onEditQueued && onRemoveQueued ? (
        <QueuedMessages messages={session?.queuedMessages ?? []} onEdit={onEditQueued} onRemove={onRemoveQueued} />
      ) : null}
      <WakeStrip sessionId={session?.id} running={isRunning} liveKey={`${session?.messages.length ?? 0}:${isRunning}`} />
      <PendingSkills rootPath={projectRootPath} running={isRunning} />
      <ActiveRunsNotice variant="always" ownRunShown={isRunning} />
      <ReviewFixLinks sessionId={session?.id} refreshKey={reviewNotice?.text} />
      {reviewNotice && (
        <p role={reviewNotice.failed ? 'alert' : 'status'} className={`flex flex-shrink-0 items-center gap-3 border-t border-ink-700 bg-ink-900 px-3 py-2 text-[13px] ${reviewNotice.failed ? 'text-danger' : 'text-ink-200'}`}>
          <span className="min-w-0 flex-1">{reviewNotice.text}</span>
          {reviewNotice.done && <Link href="/runs" className="text-accent underline underline-offset-4">Open Runs</Link>}
          <IconButton
            icon={Check}
            label="Dismiss"
            size="sm"
            onClick={(event) => {
              // This pane's own panel, found before the notice goes. Focus goes to this pane's message box, never another pane's.
              const panel = event.currentTarget.closest('[data-agent-panel]');
              setReviewNotice(null);
              // The button is removed with the notice, so focus goes to the message box rather than the page.
              panel?.querySelector<HTMLElement>('[data-agent-composer] [contenteditable="true"]')?.focus();
            }}
          />
        </p>
      )}
      <form ref={composerForm} data-agent-composer onSubmit={handleSubmit} className="shrink-0 pb-3 pt-2">
        <div className="mx-auto w-full max-w-[780px] px-3 sm:px-6">
        {showSlashPicker ? (
          <SlashCommandPicker
            commands={offeredCommands}
            query={slash.query}
            leading={slash.leading}
            onPick={(name) => {
              // One that needs nothing more is done at once; one that takes words waits for them.
              const picked = offeredCommands.find((command) => command.name === name);
              const ready = !picked?.argumentHint || (picked.argumentHint.startsWith('[') && slash?.query === name);
              if (picked?.origin === 'app' && ready && parseAppCommand(`/${name}`)) runAppCommand(name as AppCommandName, '');
              else messageBox.current?.insertCommand(name);
            }}
            onDismiss={() => setSlashDismissed(true)}
          />
        ) : null}
        <div className="rounded-2xl border border-ink-600 bg-ink-900 px-3 pb-1.5 pt-2.5 shadow-[0_6px_24px_rgba(0,0,0,0.12)] focus-within:border-accent focus-within:ring-1 focus-within:ring-accent">
          <PictureTray items={pictures.items} error={pictures.error} busy={pictures.busy} onRemove={pictures.remove} />
          <PointingTray items={pointing.items} notice={pointing.notice} offer={pointing.offer} onRemove={pointing.remove} onNote={pointing.updateNote} />
          <div className="empty:hidden [&>div]:mb-2"><FileTray items={documents.items} error={documents.error} busy={documents.busy} onRemove={documents.remove} /></div>
          {followUpsShown && (
            <div role="group" aria-label="Suggested next messages" className="mb-2 flex flex-wrap gap-2">
              {followUpsShown.map((text) => (
                <button key={text} type="button" title="Put this in the message box to edit" onClick={() => { messageBox.current?.insertText(text); spendFollowUps(); }} className="min-h-8 max-w-full truncate rounded-full border border-ink-600 px-3 text-left text-[13px] leading-5 text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{text}</button>
              ))}
            </div>
          )}
          {!projectRootPath && projectBar && prompt.trim() && (
            <div data-testid="no-project-hint" className="mb-2 flex flex-wrap items-center gap-2 text-[13px] text-ink-300">
              <span role="status">Open a folder to send this. Your message is kept.</span>
              <Button icon={FolderInput} tone="go" onClick={projectBar.onOpenFolder}>Open a folder</Button>
            </div>
          )}
          <LineNotes />
          <FileMentionInput ref={messageBox} onSlash={noteSlash} commandNames={commandNames} value={prompt} projectRoot={projectRootPath} mentions={promptMentions} onChange={(nextValue, nextMentions) => { setPrompt(nextValue); setPromptMentions(nextMentions); if (nextValue.trim()) spendFollowUps(); }} onSubmit={(nextValue, nextMentions, options) => { spendFollowUps(); send(nextValue, nextMentions, options?.now); }} mentionIndex={effectiveIndex} serverResources={serverResources} indexStatus={indexStatus} indexError={indexError} openFiles={openFiles} recentFiles={recentFiles} currentEditorFilePath={currentEditorFilePath} disabled={false} placeholder={isRunning ? (touchKeyboard() ? 'Message the agent. It reads this after its current step. Send now interrupts the step.' : 'Message the agent. It reads this after its current step. ⌘↵ sends it now.') : 'Describe the change. @ adds a file, / shows commands and skills'} onFiles={attach} />
          {voice.state === 'idle' && voice.problem && <p role="alert" className="px-1 pt-1 text-[13px] leading-[18px] text-danger">{voice.problem}</p>}
          {!projectRootPath && <p className="px-1 pb-1 text-[13px] leading-5 text-ink-400">Open a folder first. Send opens the folder chooser and keeps your message.</p>}
          <div className="ui-fit -mx-1.5 mt-1 flex items-center">
            {voice.state !== 'idle' ? <VoiceBar voice={voice} /> : <>
            <PictureButton busy={pictures.busy} disabled={isRunning} count={pictures.items.length} onAdd={(files) => void pictures.add(files)} />
            <PointingButton pointing={pointing.pointing} disabled={false} onStart={() => void pointing.start()} onStop={() => void pointing.stop()} />
            <FileButton busy={documents.busy} disabled={isRunning} count={documents.items.length} onAdd={attach} />
            <ModePicker value={agentMode} disabled={isRunning} onChange={onAgentModeChange} />
            {/* Locked while a run works, so in a narrow box they give their room to Stop and Send now. */}
            {/* Another agent sets its own effort, so Codoptic's picker is hidden then. A model with no effort setting hides it too. */}
            {!agent && effortChoices.length > 0 && (
              <span className={`flex items-center ${isRunning ? 'ui-fit-locked' : ''}`}>
                <EffortPicker value={effort} choices={effortChoices} offLabel={effortOffLabel} disabled={isRunning} onChange={onEffortChange} />
              </span>
            )}
            </>}
            <span className="ml-auto flex shrink-0 items-center gap-1">
              {voice.state === 'idle' && <span className="ui-fit-extra flex"><TodayTokens /></span>}
              {voice.state === 'idle' && <IconButton icon={Mic} label="Speak instead of typing" tip="Speak. The recording goes to a speech service." shortcut="⌥V" onClick={voice.start} />}
              {isRunning && <IconButton icon={Square} label="Stop the agent run" tip="Stop" tone="stop" className="mr-3" onClick={askStop} />}
              {voice.state !== 'idle' ? null : isRunning && onSteer && prompt.trim() ? (
                <IconButton icon={ArrowUp} filled tone="go" className="rounded-xl" label="Send now, without waiting for the agent's current step" tip={pointing.waitingPictures ? 'Send now. Points with a picture go with your next message' : 'Send now'} shortcut="⌘↵" onClick={() => sendSteer(pointing.steerText(withLineNotes(prompt.trim())), promptMentions, 'steer', pointing.clearSteered)} />
              ) : isRunning ? null : (
                !projectRootPath ? (
                  // No folder: the button opens the folder chooser instead of sending. The text stays where it is.
                  <>
                    <IconButton icon={FolderInput} filled tone="go" className="rounded-xl" label="Open a folder" tip="Open a folder first. Your message is kept." disabled={!projectBar} onClick={() => projectBar?.onOpenFolder()} />
                  </>
                ) : (
                  <IconButton icon={ArrowUp} filled tone="go" className="rounded-xl" type="submit" label="Send" shortcut="↵" disabled={!prompt.trim() && !pointing.items.length} />
                )
              )}
            </span>
          </div>
        </div>
        <div className="ui-fit mt-1.5">
        <div className="flex min-w-0 items-start justify-between gap-2 px-1">
          {projectBar ? <ProjectBar {...projectBar} locked={isRunning} /> : <span />}
          <span className="flex min-w-0 shrink-0 items-center gap-1">
            <AgentPicker
              agent={agent}
              mode={agentMode}
              views={agents.views}
              checking={agents.checking}
              failed={agents.failed}
              locked={isRunning}
              onChoose={onAgentChange}
              onOpenSettings={() => onNavigate?.('/settings#agents')}
              onOpen={() => setAgentsWanted(true)}
            />
            {agent ? (
              <AgentModelPicker agent={agent} view={agents.views?.find((item) => item.id === agent.id)} locked={isRunning} onChange={onAgentChange} onOpenSettings={() => onNavigate?.('/settings#agents')} />
            ) : (
              <ModelPicker locked={isRunning} onMore={onOpenModelConfig} />
            )}
            <AccessPicker policy={executionPolicy} locked={isRunning} onPolicy={onExecutionPolicyChange} />
          </span>
        </div>
        </div>
        </div>
      </form>
      <ConfirmDialog
        open={stopAsked && isRunning}
        title="Stop this run?"
        message={`It has worked for ${formatDuration(stopClock - (session?.runInfo?.startedAt ?? stopClock))}. Edits already made stay. You can send a message later to carry on.`}
        confirmLabel="Stop the run"
        onCancel={() => setStopAsked(false)}
        onConfirm={() => {
          setStopAsked(false);
          stopRun();
        }}
      />
      {commandDialog === 'usage' && (
        <UsageDialog
          conversation={session && projectRootPath ? { sessionId: session.id, projectRoot: projectRootPath, runId: session.runCursor?.runId } : null}
          run={session?.runInfo}
          onCompact={() => { setCommandDialog(null); runAppCommand('compact', ''); }}
          onClose={() => setCommandDialog(null)}
        />
      )}
      {commandDialog === 'resume' && <ResumeDialog conversations={conversations?.() ?? []} onPick={(id) => { setCommandDialog(null); onOpenConversation?.(id); }} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'help' && <HelpDialog commands={slashCommands} onPick={(name) => { setCommandDialog(null); setPrompt(`/${name} `); }} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'skills' && <SkillsDialog projectRoot={projectRootPath} model={evalModel} lastRun={lastFinishedRun} skills={slashCommands.filter((command) => command.origin === 'skill')} onChanged={loadCommands} onPick={(name) => { setCommandDialog(null); setPrompt(`/${name} `); }} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'agents' && <AgentsDialog projectRoot={projectRootPath} model={evalModel} lastRun={lastFinishedRun} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'hooks' && <HooksDialog projectRoot={projectRootPath} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'effort' && <EffortDialog choices={effortChoices} value={effort} offLabel={effortOffLabel} onPick={(level) => { setCommandDialog(null); onEffortChange(level); }} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'status' && <StatusDialog projectRoot={projectRootPath} model={providerSummary} effort={effortText} title={session?.title} running={isRunning} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'sandbox' && <SandboxDialog onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'keybindings' && <KeybindingsDialog onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'debug' && <DebugDialog projectRoot={projectRootPath} model={providerSummary} effort={effortText} title={session?.title} running={isRunning} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'eval-review' && <EvalReviewDialog projectRoot={projectRootPath} onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'doctor' && <DoctorDialog onClose={() => setCommandDialog(null)} />}
      {commandDialog === 'recap' && <RecapDialog onPick={(id) => { setCommandDialog(null); onOpenConversation?.(id); }} onClose={() => setCommandDialog(null)} />}
      <ConfirmDialog
        open={Boolean(shorten)}
        title={shorten?.side === 'from' ? 'Shorten from here?' : 'Shorten up to here?'}
        message={shorten?.side === 'from' ? 'What came before this message stays word for word. This message and what follows become a summary. The files stay as they are.' : 'What came before this message becomes a summary. This message and what follows stay word for word. The files stay as they are.'}
        confirmLabel="Shorten"
        onCancel={() => setShorten(null)}
        onConfirm={() => {
          const cut = shorten;
          setShorten(null);
          if (!cut || !session || !projectRootPath) return;
          setReviewNotice({ text: 'Shortening the conversation…' });
          void compactConversation({ sessionId: session.id, projectRoot: projectRootPath, runId: session.runCursor?.runId }, '', cut).then((text) => setReviewNotice({ text }), (error: Error) => setReviewNotice({ text: error.message, failed: true }));
        }}
      />
      <ConfirmDialog
        open={commandDialog === 'rewind'}
        title="Go back to your last message?"
        message="It returns to the message box to edit. What the agent said after it is dropped, and the files it changed go back to how they were."
        confirmLabel="Go back"
        onCancel={() => setCommandDialog(null)}
        onConfirm={() => {
          setCommandDialog(null);
          const last = [...(session?.messages ?? [])].reverse().find((message) => message.role === 'user');
          if (last) onEditPrompt(last.id);
        }}
      />
      {rulesOpen && projectRootPath && (
        <Dialog title="Permission rules" description="What the agent may do in this project without asking you." onClose={() => setRulesOpen(false)}>
          <PermissionRulesPanel rootPath={projectRootPath} />
        </Dialog>
      )}
      {toolServersOpen && projectRootPath && (
        <Dialog title="Tool servers" description="The servers the agent may use here, and what each gives it." onClose={() => setToolServersOpen(false)}>
          <ToolServersScreen rootPath={projectRootPath} />
        </Dialog>
      )}
    </div>
  );
}
