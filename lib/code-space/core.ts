import type { OutsideAgentId } from '@/lib/agents/outside/types';
import type { AttachedFile } from '@/lib/remote/attachmentLimits';
import type { RunEvidence } from '@/lib/code-space/agent/runEvidence';
import type { RunInfo } from './runInfo';
import type { CodeSpaceAgentMode } from './agentModes';
import type { RepoSourceConfig, RepoSourceType } from '@/lib/agent/repo/repoTypes';

export type CodeSpaceProjectSourceType = RepoSourceType | 'browser-folder' | 'zip';
export interface CodeSpaceGitMetadata {
  branch?: string;
  changedFiles?: number;
  stagedFiles?: number;
  untrackedFiles?: number;
  ahead?: number;
  behind?: number;
  latestCommit?: string;
}

export interface CodeSpaceProject {
  id: string;
  name: string;
  sourceType: CodeSpaceProjectSourceType;
  rootPath?: string;
  repoRef?: string;
  branch?: string;
  provider?: 'github' | 'local' | 'browser' | 'zip';
  createdAt: number;
  updatedAt: number;
  treeState: Record<string, boolean>;
  active: boolean;
  permissions: {
    canRead: boolean;
    canWrite: boolean;
    browserHandleGranted?: boolean;
  };
  git?: CodeSpaceGitMetadata;
  cachedFileMetadata?: Record<string, CodeSpaceFileMetadata>;
  source?: RepoSourceConfig;
}

export interface CodeSpaceFileMetadata {
  path: string;
  type: 'file' | 'dir';
  size?: number;
  modifiedAt?: number;
  hidden?: boolean;
  dirty?: boolean;
  generated?: boolean;
}

export interface CodeSpaceTreeNode extends CodeSpaceFileMetadata {
  name: string;
  children?: CodeSpaceTreeNode[];
  loading?: boolean;
}

export interface CodeSpaceEditorTab {
  id: string;
  projectId: string;
  path: string;
  language: string;
  contentHash: string;
  dirty: boolean;
  pinned: boolean;
  preview: boolean;
  scrollPosition?: { top: number; left: number };
  cursorPosition?: { lineNumber: number; column: number };
  lastOpenedAt: number;
}

/** An Undo the person can press on a tool line for a short while, such as a memory just saved or forgotten. */
export interface CodeSpaceUndo {
  token: string;
  /** What the Undo reverses, in plain words, e.g. "Saved memory memories/prefs.md". */
  label: string;
  /** When the Undo lapses, as epoch milliseconds. */
  expiresAt: number;
  path: string;
}

export interface CodeSpaceToolCall {
  id: string;
  name: string;
  status: 'queued' | 'running' | 'success' | 'error';
  summary: string;
  input?: unknown;
  output?: unknown;
  error?: string;
  durationMs?: number;
  /** Pictures and links a tool server returned, shown on the tool line. */
  media?: { pictures?: string[]; links?: Array<{ uri: string; name: string }>; card?: { uri: string; server: string; tool: string } };
  /** An Undo for this call's change, shown on its tool line until it lapses. */
  undo?: CodeSpaceUndo;
  /** Project files this call saved as pictures. */
  saved?: string[];
  /** The picture job this call started, for its progress line. */
  jobId?: string;
  createdAt: number;
  updatedAt: number;
}

export type AgentRunFeedEntryKind =
  | 'progress'
  | 'tool'
  | 'patch'
  | 'terminal'
  | 'validation'
  | 'review'
  | 'subagent'
  | 'approval'
  | 'error'
  | 'done'
  | 'evidence';

export interface AgentRunFeedEntry {
  id: string;
  kind: AgentRunFeedEntryKind;
  title: string;
  detail?: string;
  status?: 'running' | 'success' | 'error' | 'warning' | 'pending';
  /** One button on a progress line, such as Sign in again or Connect Neon. */
  action?: { label: string; href: string };
  /** A measure card for the person to start or leave (propose_number_goal). */
  improve?: { settings: import('@/lib/code-space/runtime/goalStore').ImproveSettings; reason: string };
  filePath?: string;
  command?: string;
  added?: number;
  removed?: number;
  hunks?: number;
  diff?: string;
  /** Browser evidence (a screenshot or console lines) the run view shows with its own card. */
  evidence?: RunEvidence;
  createdAt: number;
  updatedAt?: number;
}

export interface PatchHistoryEntry {
  patchId: string;
  batchId: string;
  filePath: string;
  mode: 'proposed' | 'applied' | 'repaired' | 'restored';
  status: 'pending' | 'applied' | 'failed' | 'rejected';
  added: number;
  removed: number;
  hunks: number;
  diff: string;
  explanation?: string;
  createdAt: number;
  updatedAt?: number;
}

/** The kind of work a run declares when it starts. A bug fix must reproduce the bug before it edits source. */
export type TaskKind = 'bug_fix' | 'feature' | 'refactor' | 'docs' | 'other';

/**
 * What proves a requirement, checked by the harness against this run: a command that exited 0 after the last edit,
 * a file the run changed, or a browser check. `seq` orders it against edits, so evidence from before an edit does not count.
 */
export type RequirementEvidence =
  | { kind: 'command'; command: string; seq: number }
  | { kind: 'file'; path: string; seq: number }
  | { kind: 'browser'; url: string; seq: number }
  /** An action that was itself asked for, such as telling the person or watching a command. */
  | { kind: 'tool'; tool: string; seq: number };

export interface PlanRequirement {
  /** Stable for the whole run, and the same id the plan, the todo list, helpers and the goal judge use: R1, R2... */
  id: string;
  text: string;
  /** From the plan's Acceptance section, or declared by the model with declare_work when the plan has none. */
  source: 'plan_acceptance' | 'declared';
  /** unchecked: it applies, and this run had no way to check it. Shown as such, never as done. */
  status: 'open' | 'met' | 'unchecked' | 'not_applicable';
  /** Why it is not applicable, in words for the person. */
  reason?: string;
  evidence: RequirementEvidence[];
}

export interface ImplementationContract {
  id: string;
  sourcePromptHash: string;
  createdAt: number;
  updatedAt: number;
  requirements: PlanRequirement[];
  taskKind?: TaskKind;
}

/** A mark on a finished reply. `reason` is the person's own words, given with a bad mark. */
export interface ReplyFeedback {
  rating: 'good' | 'bad';
  reason?: string;
  at: number;
}

/** Longest reason the person can give for a bad reply. */
export const REPLY_REASON_MAX = 500;

export interface CodeSpaceMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool' | 'reasoning';
  content: string;
  createdAt: number;
  metadata?: {
    runId?: string;
    /** A message the person typed while the run was going, shown where the agent read it. */
    steered?: boolean;
    /** A system message meant for the person (not the model) that is not an error; the panel shows it as a status line. */
    notice?: boolean;
    /** Pictures sent with this message. Files sent from the phone are listed in its text instead. */
    attachments?: AttachedFile[];
    /** The project was busy with another run, and this conversation's run can work in its own copy instead. */
    offerOwnCopy?: boolean;
    /** The person's good or bad mark on a finished reply, kept on this Mac. A bad reason is only offered as a lesson to keep. */
    feedback?: ReplyFeedback;
    /** Up to three suggested next messages the finished reply named. Pressing one only fills the message box. */
    followUps?: string[];
    /** The request never reached the agent, so it was not sent. The person can retry it once. */
    notSent?: boolean;
    /** `offline`: the browser has no network. `unreachable`: online, but Codoptic's server could not be reached. */
    notSentReason?: 'offline' | 'unreachable';
    /** What was sent with the request, kept so a retry sends the same thing again. */
    retry?: { mentions: unknown[]; options: unknown };
  };
}

export interface CodeSpaceClarifyingQuestion {
  id: string;
  /** What it is about in a word or two, for the tab it stands under when several are asked together. */
  header?: string;
  question: string;
  choices: string[];
  allowMultiple?: boolean;
  /** Why this answer materially changes scope/design — shown to the user above the choices. */
  rationale?: string;
  /** Richer labeled options (preferred over bare `choices` when present). */
  options?: Array<{ label: string; description?: string; /** The one the agent would pick; listed first. */ recommended?: boolean }>;
}

/** Serializable pending diff stored on the agent session so review cards survive reload. */
export interface CodeSpaceSessionPendingDiff {
  diffId: string;
  filePath: string;
  oldContent: string;
  newContent: string;
  deleted?: boolean;
  explanation?: string;
  unifiedDiff?: string;
  hunks: Array<{
    id: string;
    index: number;
    header: string;
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: string[];
  }>;
  hunkStatus: Record<string, 'accepted' | 'rejected'>;
}

export interface CodeSpaceSessionDiffConfirmation {
  sessionId: string;
  runId: string;
  files: Array<{ path: string; deleted: boolean; unifiedDiff: string }>;
  unifiedDiff: string;
  isGit: boolean;
  summary: string;
}

export interface CodeSpaceChangesetFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  patch?: string;
}

export interface CodeSpaceChangeset {
  id: string;
  sessionId: string;
  projectId: string;
  files: CodeSpaceChangesetFile[];
  hunks: Array<{ filePath: string; header: string; patch: string; accepted?: boolean }>;
  status: 'draft' | 'partially-applied' | 'applied' | 'rejected' | 'reverted';
  appliedAt?: number;
  revertedAt?: number;
  validationSummary?: string;
}

export interface CodeSpaceAgentSession {
  id: string;
  projectId: string | null;
  title: string;
  status: 'idle' | 'planning' | 'applying' | 'reviewing' | 'checking' | 'finalized' | 'blocked' | 'running' | 'waiting_review' | 'verified' | 'needs_review' | 'cancelled' | 'interrupted';
  mode: CodeSpaceAgentMode | 'fresh-start';
  messages: CodeSpaceMessage[];
  toolCalls: CodeSpaceToolCall[];
  plan: string[];
  clarifyingQuestions: CodeSpaceClarifyingQuestion[];
  /** In-progress MCQ selections keyed by question id — restored after refresh. */
  clarifyingQuestionAnswers?: Record<string, string[]>;
  /** Pending patch review cards shown in the agent panel. */
  pendingPanelDiffs?: CodeSpaceSessionPendingDiff[];
  /** Pre-validation diff gate awaiting user confirm/cancel. */
  diffConfirmation?: CodeSpaceSessionDiffConfirmation;
  planMarkdown?: {
    filePath: string;
    content: string;
    createdAt: number;
    buildStatus?: 'available' | 'running' | 'completed' | 'failed';
  };
  todos: Array<{ id: string; text: string; done: boolean }>;
  changesets: CodeSpaceChangeset[];
  verificationResults: Array<{ id: string; command: string; status: 'passed' | 'failed' | 'skipped'; output: string }>;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  /** Kept at the top of the conversation list. */
  pinned?: boolean;
  /** When the person last had it open; newer activity marks it as not read. */
  seenAt?: number;
  localCacheVersion: number;
  toolBudget: number;
  /** The agent that does the work in this conversation, when it is not Codoptic's own. The next message goes to it too. */
  agent?: { id: OutsideAgentId; model?: string; effort?: 'low' | 'medium' | 'high' };
  /** The conversation's runs work in their own copy of the project (its own branch). Remembered for the conversation. */
  ownCopy?: boolean;
  /** The branch the conversation's own copy works on, once a run has made it. */
  copyBranch?: string;
  /** How the last run in its own copy ended: the files it changed, whether its folder was removed, and any problem. */
  copyEnd?: { files: string[]; removed: boolean; problem?: string };
  toolCallCount: number;
  filesChanged: string[];
  runFeed?: AgentRunFeedEntry[];
  /** The saved-workflow events of this session (workflow.*), kept so the run card is rebuilt the same way after a reload. */
  workflowEvents?: Array<{ id: string; type: string; payload: unknown; createdAt: number }>;
  patchHistory?: PatchHistoryEntry[];
  coverageLedger?: ImplementationContract;
  agentChangesets: Array<{
    filePath: string;
    beforeContent: string;
    afterContent: string;
    deleted?: boolean;
    acceptedAt: number;
  }>;
  /** Last server event sequence seen for `runId`; lets a reloaded page reattach and replay only newer events. */
  runCursor?: { runId: string; sequence: number };
  /** The current or last run: model, tokens, timing, the run line and its goal. */
  runInfo?: RunInfo;
  /** A run the server started again for this session's goal, which no message on the page started. */
  followRunId?: string;
  /** The page lost its connection to a run that may still be going. Offers Try again (reattach) while the session is interrupted. */
  connectionLost?: boolean;
  /** The run was approved and is waiting for a free run slot to continue. Set by `run.waiting_for_slot`, cleared when the tool runs. */
  waitingForSlot?: boolean;
  /** Messages sent during the run that the agent has not read yet. They can be edited or removed until it reads them. */
  queuedMessages?: Array<{ id: string; text: string }>;
  runtimePhase?: string;
  runtimeStatus?: 'running' | 'verified' | 'needs_review' | 'failed' | 'cancelled';
  /** Set on a branch made with "Branch from here": the conversation it was cut from, and whether the agent's memory came across. */
  forkedFrom?: { sessionId: string; title: string; carriedMemory: boolean };
  knowledgeGraph?: {
    projectId: string;
    nodeCount: number;
    edgeCount: number;
    viewUrl: string;
    reportPath?: string;
    createdAt: number;
  };
}

export type CodeSpaceBottomTab = 'problems' | 'output' | 'debug' | 'terminal';

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.css': 'css',
  '.scss': 'scss',
  '.html': 'html',
  '.md': 'markdown',
  '.mdx': 'mdx',
  '.py': 'python',
  '.rb': 'ruby',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.php': 'php',
  '.cs': 'csharp',
  '.cpp': 'cpp',
  '.c': 'c',
  '.h': 'c',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.xml': 'xml',
  '.sql': 'sql',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.dsl': 'codoptic',
};

const CODE_OR_DSL_EXTENSIONS = new Set([
  ...Object.keys(EXTENSION_LANGUAGE_MAP),
  '.vue',
  '.svelte',
  '.astro',
  '.prisma',
  '.graphql',
  '.gql',
]);

export function detectCodeSpaceLanguage(filePath: string): string {
  const basename = filePath.split('/').pop() ?? filePath;
  if (basename === 'Dockerfile' || basename.endsWith('.Dockerfile')) return 'dockerfile';
  if (basename === 'Makefile') return 'makefile';
  const ext = basename.includes('.') ? `.${basename.split('.').pop()}`.toLowerCase() : '';
  return EXTENSION_LANGUAGE_MAP[ext] ?? 'plaintext';
}

/** Folders a build, an installer or a tool makes. Every other file is listed, dot files and lock files included (user's choice, 26 Dec 2026). */
const MADE_FOLDERS = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'obj', 'coverage', 'playwright-report', 'test-results', 'vendor', 'venv', 'site-packages', '__pycache__', 'tmp', 'temp', 'cache',
  '.git', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.vercel', '.venv', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.gradle', '.idea', '.agent', '.codoptic-cache',
]);
const SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** Whether the file tree leaves a path out until hidden files are asked for. */
export function isCodeSpaceHiddenPath(filePath: string, leafIsDirectory = false): boolean {
  const parts = filePath.split('/').filter(Boolean);
  return parts.some((part, index) => {
    const name = part.toLowerCase();
    return index < parts.length - 1 || leafIsDirectory ? MADE_FOLDERS.has(name) : SYSTEM_FILES.has(name);
  });
}

export function validateFreshStartManifest(filePaths: readonly string[]): {
  ok: boolean;
  planningFiles: string[];
  dslOrCodeFiles: string[];
  missing: string[];
} {
  const normalized = filePaths
    .map((filePath) => filePath.replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter((filePath) => filePath && !isCodeSpaceHiddenPath(filePath));

  const planningFiles = normalized.filter((filePath) => {
    const lower = filePath.toLowerCase();
    return lower.endsWith('.md') && /(plan|planning|instruction|instructions|spec|requirements|brief)/.test(lower);
  });

  const planningSet = new Set(planningFiles);
  const dslOrCodeFiles = normalized.filter((filePath) => {
    if (planningSet.has(filePath)) return false;
    const basename = filePath.split('/').pop() ?? filePath;
    if (basename === 'Dockerfile' || basename === 'Makefile') return true;
    const ext = basename.includes('.') ? `.${basename.split('.').pop()}`.toLowerCase() : '';
    return CODE_OR_DSL_EXTENSIONS.has(ext);
  });

  const missing: string[] = [];
  if (planningFiles.length === 0) missing.push('planning/instruction markdown');
  if (dslOrCodeFiles.length === 0) missing.push('DSL or code files');

  return {
    ok: missing.length === 0,
    planningFiles,
    dslOrCodeFiles,
    missing,
  };
}

// Motivation vs Logic: Two saved projects that resolve to the same folder (or the same remote
// clone URL) represent a single user intent—even if their generated IDs diverge slightly. We
// expose a normalized key so the sidebar can dedupe entries that point at the same project.
export function getCodeSpaceProjectDedupKey(
  project: Pick<CodeSpaceProject, 'id' | 'rootPath' | 'source' | 'repoRef'>,
): string {
  const normalizedRoot = project.rootPath
    ?.replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .trim()
    .toLowerCase();
  if (normalizedRoot) return `root:${normalizedRoot}`;
  const repoUrl = project.source?.repoUrl?.trim().toLowerCase();
  if (repoUrl) return `repo:${repoUrl}`;
  const repoRef = project.repoRef?.trim().toLowerCase();
  if (repoRef) return `ref:${repoRef}`;
  return `id:${project.id}`;
}

// Motivation vs Logic: Re-adding the same folder (or hydrating older storage that still has a
// stale duplicate) used to leave the user with two identical sidebar rows. Dedupe by the shared
// key, prefer the most recently touched (or currently active) entry, and report which rows can be
// purged from IndexedDB so storage stays consistent with the rendered list.
export function dedupeCodeSpaceProjects(projects: CodeSpaceProject[]): {
  kept: CodeSpaceProject[];
  removed: CodeSpaceProject[];
} {
  const byKey = new Map<string, CodeSpaceProject>();
  const removed: CodeSpaceProject[] = [];

  for (const project of projects) {
    const key = getCodeSpaceProjectDedupKey(project);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, project);
      continue;
    }
    const preferProject =
      project.updatedAt > existing.updatedAt ||
      (project.updatedAt === existing.updatedAt && project.active && !existing.active);
    if (preferProject) {
      removed.push(existing);
      byKey.set(key, { ...project, active: project.active || existing.active });
    } else {
      removed.push(project);
      if (project.active && !existing.active) {
        byKey.set(key, { ...existing, active: true });
      }
    }
  }

  return { kept: Array.from(byKey.values()), removed };
}

/** The project id a folder always gets, so that opening it again finds its conversations. */
export function projectIdForRoot(rootPath: string, fallback: string = String(Date.now())): string {
  return `project:${rootPath.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || fallback}`;
}

export function createCodeSpaceProject(input: {
  name: string;
  sourceType: CodeSpaceProjectSourceType;
  rootPath?: string;
  repoRef?: string;
  source?: RepoSourceConfig;
}): CodeSpaceProject {
  const now = Date.now();
  const stableKey = input.rootPath ?? input.repoRef ?? input.name;
  return {
    id: input.rootPath ? projectIdForRoot(input.rootPath, String(now)) : `project:${stableKey.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || now}`,
    name: input.name,
    sourceType: input.sourceType,
    rootPath: input.rootPath,
    repoRef: input.repoRef,
    provider:
      input.sourceType === 'github'
        ? 'github'
        : input.sourceType === 'browser-folder'
          ? 'browser'
          : input.sourceType === 'zip'
            ? 'zip'
            : 'local',
    createdAt: now,
    updatedAt: now,
    treeState: { '.': true },
    active: false,
    permissions: {
      canRead: true,
      canWrite: input.sourceType !== 'github' || Boolean(input.rootPath),
      browserHandleGranted: input.sourceType === 'browser-folder',
    },
    source: input.source,
  };
}
