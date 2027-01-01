import type { McpManager } from '../mcp/manager';
import type { AppRun } from '../mcp/appRun';
import type { EffortLevel } from '@/lib/agent/providers/effort';
import type { ProviderSession } from '@/lib/agent/providers';
import type { ToolImage, ToolRefusal } from '@/lib/agent/providers/types';
import { type FileCheckpoint } from '../checkpointManager';
import type { DiskSkill } from '../skillFormat';
import { type AutonomyLevel } from '@/lib/code-space/domain';
import { type AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { CodeSpaceUndo } from '@/lib/code-space/core';
import { type AgentEventType } from '../events';
import {
  type PatchHistoryEntry,
  type ImplementationContract,
  type CodeSpaceClarifyingQuestion,
} from '@/lib/code-space/core';
import { type AgentArtifact } from '@/lib/code-space/agent/artifacts';
import { type SubagentSpawnRequest, type SubagentResult } from '../subagentRunner';
import type { HelperControls } from '../helperBoard';
import { type ContextLedger } from '../contextLedger';
import { BrowserController } from '../browserController';
import { ToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

export interface LedgerEntry {
  beforeContent: string;
  afterContent: string;
  deleted: boolean;
  existedBefore: boolean;
  /** A file made as bytes (an Office file): its SHA-256 when it was made. Undo removes it only while it still matches. */
  sha256?: string;
}

export interface ToolExecutionResult {
  content: string;
  isError?: boolean;
  /** Failed validation/test/lint commands are feedback for the agent, not terminal user errors. */
  recoverable?: boolean;
  /** Set when the call did not run because it was not allowed to, and why. */
  refused?: ToolRefusal;
  command?: string;
  /** The exit status of a command that ran (null when it was killed or never ran). */
  exitCode?: number | null;
  /** What each command of the line's last pipe exited with, when it had one. */
  stages?: number[];
  /** The same for every pipe of a line with several, in the order they ran. */
  pipes?: number[][];
  artifactId?: string;
  parked?: boolean;
  /** Pictures for a model that takes images (read_file on a screenshot). */
  images?: ToolImage[];
  /** Pictures (ids in the attachment store, so no event carries their bytes) and links a tool server returned, for the person's tool line. */
  media?: { pictures?: string[]; links?: Array<{ uri: string; name: string }> };
  /** An Undo for a change this call made, such as a memory saved. */
  undo?: CodeSpaceUndo;
  /** Project files this call saved as pictures, as data: the chat shows them as cards without reading the text. */
  saved?: string[];
}

export interface RecoverableToolFailure {
  tool: string;
  command: string;
  artifactId?: string;
  output: string;
  at: number;
}

export type EditFailureCode =
  | 'SEARCH_NOT_FOUND'
  | 'SEARCH_NOT_UNIQUE'
  | 'SYNTAX_ERROR'
  | 'AST_PREVALIDATION_FAILED';

export interface EditFailure {
  code: EditFailureCode;
  message: string;
  line?: number;
  at: number;
}

/** Persisted checkpoint plus a hook so the runtime can record it to the store. */
export type CheckpointSink = (checkpoint: FileCheckpoint) => void | Promise<void>;

/** The critic's verdict, set only through record_verdict (audit H-05). Prose cannot set it. */
export interface ReviewFinding {
  title: string;
  /** What goes wrong, with the input or state that makes it happen. */
  problem: string;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number;
  suggestion?: string;
  /** The line of code the finding is about, as it is in the file. A security audit keeps it as evidence. */
  evidence?: string;
}
export interface ReviewReport {
  findings?: ReviewFinding[];
  /** One per finding it was given, by number. */
  rulings?: Array<{ finding: number; real: boolean; reason: string }>;
}

export type RecordedVerdict = { status: 'pass' } | { status: 'concerns'; concern: string };

export interface CodeAgentContext {
  /** What the model replies of this run are for, in the usage record. Unset: a chat reply, or a helper's. */
  usageKind?: import('@/lib/analytics/types').UsageKind;
  /** When this run began, and whether it goes on by itself (a wake or a restart) rather than from a message of the person. */
  runStartedAt?: number;
  goesOnByItself?: boolean;
  /** The last diagram source compile_diagram passed in this run, with its counts. */
  lastDiagram?: { dsl: string; stats: { groups: number; nodes: number; edges: number; isolatedNodes: number } };
  /** Set on a run whose result is a diagram for a person to read: compile_diagram then refuses one too large to read at a glance. */
  readableDiagram?: { maxNodes: number; maxEdges: number };
  /** How to reach the run's model, for a tool that needs a second opinion on one small question. */
  modelSession?: ProviderSession;
  /** The run's model takes pictures in tool results (set once per run from its provider and model). read_file attaches an image only when true. */
  imageInput?: boolean;
  /** Folder rules shown so far, keyed by file, so a compaction can reload them (audit M-07). */
  nestedRuleTexts?: Map<string, string>;
  /** Skills loaded from disk for this run, already gated by workspace trust (skills.md Phase 1). */
  diskSkills?: DiskSkill[];
  /** When set, each turn re-reads the skills so a skill added or trusted during the run can be used. */
  liveSkills?: boolean;
  /** The run's MCP servers and tool catalogue. Absent means no MCP tool can run (MCP audit Phase 3). */
  mcp?: McpManager;
  /** The Plugins page's answer for this run's apps on the person's list: what each tool may do (appRun.ts). Absent means today's rule. */
  appRun?: AppRun;
  /** Set on a governed helper: edits outside it are refused at the write path (audit M-05). */
  ownership?: { allowedPaths: string[]; forbiddenPaths: string[] };
  /** Set by record_verdict on a critic's context. Read by the runner, never parsed from text. */
  recordedVerdict?: RecordedVerdict;
  /** Set on a fact-checker: record_verdict then needs this many checks whose quoted source line is found in the cited file. */
  verdictEvidence?: { minChecks: number };
  /** Set on a code reviewer or on the one that checks its findings (codeReview.ts): what it reported, by tool call only. */
  review?: ReviewReport;
  /** Hashes of the contents create_files has written to each file this run, oldest first (the last 20). */
  writtenVersions?: Map<string, string[]>;
  /** The whole build was listed once, before the run's first writers started. */
  buildListed?: boolean;
  /** The files of that list. A file outside it (a check, a dump) is small work the main agent writes itself. Unset when the list failed. */
  buildPaths?: Set<string>;
  /** Asks a model, in a call of its own, for every file the build still needs (buildList.ts). */
  /** Whether the person asked for a change at all. Absent for goals, approved plans and runs that go on by themselves, where work was asked for. */
  changeJudge?: import('../changeAsked').ChangeJudge;
  planBuildList?: (started: import('../buildList').BuildFile[]) => Promise<import('../buildList').BuildFile[]>;
  root: string;
  /** The project folder itself, when the run works in its own copy (`root`). Pull requests are recorded against it. */
  mainRoot?: string;
  /** Where run_command's shell was left by the previous command (cd persists, as in Claude Code). */
  shellCwd?: string;
  /** The folder this run left when it entered a worktree. Unset: the run is not inside a worktree it entered. */
  worktreeHome?: string;
  /** The id of the worktree this run entered. Saved with the conversation so a pause can re-enter it. */
  worktreeId?: string;
  /** Folders the person added with /add-dir. Files there are named by absolute path. */
  extraDirs?: string[];
  runId: string;
  projectId: string;
  sessionId: string;
  /** The loop journal this run keeps. A helper has its own, so it does not load or hold the parent conversation's journal. Unset: the session id. */
  journalId?: string;
  autonomy: AutonomyLevel;
  emit: (event: AgentSSEEvent) => void | Promise<void>;
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>;
  /** Original → latest content per touched path; powers the final cumulative diff. */
  ledger: Map<string, LedgerEntry>;
  /** Validation commands the agent ran itself with run_command that passed (audit GM-2). Counted by the verdict. */
  passedChecks?: string[];
  /** The agent's own checks that failed, with the end of their output, and those that failed and later passed: what learning looks at. */
  failedChecks?: Map<string, string>;
  recoveredChecks?: Map<string, string>;
  /** How long an approval waits for the person. Set for goal runs, which nobody may be watching; otherwise it waits for an answer. */
  approvalTimeoutMs?: number;
  /** Why the agent left an open item (a module without a test, a file outside the task) as it is, by path. */
  leftAsIs?: Map<string, string>;
  /** Runs a script the model wrote; set by the loop, which puts each call the script makes through its own gates. */
  runScript?: (call: import('@/lib/agent/providers').ToolCall) => Promise<ToolExecutionResult>;
  /** Background jobs that ended since the last turn, told to the model at the start of the next one. */
  finishedJobs?: Array<{ jobId: string; command: string; exitCode: number | null; byPerson?: boolean }>;
  /** Immutable per-edit history for Cursor-like live patch cards. */
  patchHistory?: PatchHistoryEntry[];
  /** Requirement coverage ledger for build-from-plan and large implementation runs. */
  implementationContract?: ImplementationContract;
  /** Paths proposed (but NOT written) under suggest_only autonomy — pending user accept/reject. */
  proposedFiles: Set<string>;
  /** Directories intentionally created without tracked file content during this run. */
  createdDirectories?: Set<string>;
  /** Files this run copied in whole (pictures and the like), which the ledger of text changes cannot hold. */
  copiedFiles?: Set<string>;
  /** Latest proposed before/after per path (suggest_only); used for final pre-completion validation. */
  proposedLedger: Map<
    string,
    Pick<LedgerEntry, 'beforeContent' | 'afterContent' | 'existedBefore'> & { /** The review card it is shown on. */ card?: string }
  >;
  /** Recoverable edit_file failures per path — cleared when a working edit lands. */
  editFailures: Map<string, EditFailure[]>;
  /**
   * A whole-file write that did not parse, kept so the model can fix the reported lines with edit_file instead of
   * resending the whole file. `base` is what the file held when the draft was made: the draft only applies while it
   * still does.
   */
  syntaxDrafts?: Map<string, { content: string; base: string }>;
  /** Recoverable failed validation/terminal commands that must be fixed and re-run before completion. */
  recoverableFailures?: Map<string, RecoverableToolFailure>;
  /** Files the model has read this run. */
  readFiles: Set<string>;
  /** Artifacts produced during the run, keyed by artifactId. */
  artifacts: Map<string, AgentArtifact>;
  /** Checkpoints captured during the run (per edit_file apply). */
  checkpoints: FileCheckpoint[];
  /** Plan mode: clarifying questions the model asked (terminal — pauses the run). */
  planClarification?: { questions: CodeSpaceClarifyingQuestion[] };
  /** Code mode: on-demand tools whose schemas load_tools added to later turns. */
  loadedTools?: Set<string>;
  /** Reverse reads made this run, and whether a spec has been written: the reverse answer notes once that claims can be written. */
  reverseReads?: number;
  reverseSpecWritten?: boolean;
  /** Plan mode: the finalized plan artifact the model authored (terminal). */
  planArtifactRequest?: {
    planMarkdown: string;
    summary: string;
    inspectedFiles: string[];
    status: 'ready' | 'needs_review';
  };
  /** Called for everything the model stream gives (words, thinking, a tool call being written, a status), so a working helper never counts as silent. */
  noteModelActivity?: () => void;
  /** True inside a helper subagent: its text is shown as a status line, not as chat messages. */
  isSubagent?: boolean;
  /**
   * A reviewer's shell: run_command runs with the whole project held read-only by the operating system, with no network and
   * no background jobs, and needs no approval, since it cannot change anything the run made.
   */
  readOnlyShell?: boolean;
  /**
   * 'off' asks the model not to think before it answers, on every turn of this run. Writer helpers work from a spec they
   * have read: in an A/B on one module (23 Dec 2026), Nemotron Super VL with thinking off wrote it in about 78 s (8/12 and
   * 10/12 hidden tests); with thinking on, 3 of 4 tries ran out of tokens or hit the gateway's 275 s limit with no file.
   * 'on' is the person's choice: the model thinks before each step where it can.
   */
  thinking?: 'off' | 'on';
  /** How hard the run thinks (effort.ts). Off or unset sends nothing; helpers inherit it from the run that started them. */
  effort?: EffortLevel;
  /** This connection takes a file's text as plain replies and not inside create_files (see deadlineCreateFilesSpec). */
  fileTextFollows?: boolean;
  /** How many times a Stop hook has sent this run back to work. On the run, not on a loop, so a second loop (validation) cannot start the cap again. */
  stopHookBlocks?: number;
  taskHookBlocks?: number;
  /** Code mode: spawn an isolated subagent (wired by the runtime). Absent in subagent contexts. */
  spawnSubagent?: (request: SubagentSpawnRequest) => Promise<SubagentResult>;
  /**
   * The run's background helpers (main agent only). Set by the run's SubagentRunner: spawn with background, wait, message and
   * stop go through it, and the completion gate and the panel read it.
   */
  helpers?: HelperControls;
  /** The file is being written by a background helper, so the main agent's edit must wait; the reason is what to say. */
  heldByHelper?: (file: string) => string | undefined;
  /** A helper only: the files other live helpers hold in this folder, so a failure in their files is not counted against this one. */
  otherHelperFiles?: () => Array<{ file: string; label: string }>;
  /**
   * Notes for this context's next turn: the main agent gets the reports of helpers that ended, a helper gets the messages the
   * main agent sent it. Each note is handed over once.
   */
  takeHelperNotes?: () => string;
  /** A background helper: a steer message does not end it or cut its reply short; only the main agent reads those. */
  background?: boolean;
  /** Durable memory update proposals captured during this run; never written directly. */
  memoryUpdateProposals?: Array<{ path: string; content: string; reason: string }>;
  contextLedger?: ContextLedger;
  browser?: BrowserController;
  registry: ToolRegistry;
  permission: PermissionManager;
  terminal: TerminalRunner;
  onCheckpoint?: CheckpointSink;
  signal?: AbortSignal;
  todoBoard?: import('../todoBoard').TodoBoard;
  /** A background helper: its id (its owner on the task list), and what it tells the main agent. Absent for the main agent. */
  helperId?: string;
  tellMain?: (input: { kind: string; text: string; files?: string[] }) => { ok: boolean; text: string };
  /** A helper sends another helper of the same run a message (team_message). Absent for the main agent. */
  teamMessage?: (input: { to: string; text: string }) => { ok: boolean; text: string };
  /** A claim (taken) or a release of a task-list item by this helper, so its team member lists it. */
  teamItem?: (itemId: string, taken: boolean) => void;
  /** The run's requirement ledger and bug-fix gate (Code mode only; helpers and other modes have none). */
  work?: import('../workTracker').WorkTracker;
  readHashes?: Map<string, string>;
  /** Nested AGENTS.md/CLAUDE.md files already shown to the model this run (each is surfaced once). */
  surfacedInstructions?: Set<string>;
  /** Files whose importers read_file has already listed, and the import map it read them from. */
  importersShown?: Set<string>;
  importersByFile?: Promise<Map<string, string[]> | null>;
  permissionMode?: 'ask' | 'plan' | 'code';
  persistWorkGraph?: (packages: import('../agentOrchestrator').WorkPackage[]) => Promise<string>;
  writeAllowlist?: string[];
  frozenTestRoots?: string[];
  /** The person's request for this run, as typed. A new file it names is never refused as a throwaway check. */
  userRequest?: string;
  /** Another conversation's work in a file this run was told about (othersWork.ts). */
  toldOfOthers?: Set<string>;
  /** Every message the person sent in this conversation, oldest first. */
  personSaid?: string[];
  /** What this run was given, for the figure check of a made document (documents/givenFigures.ts). Unset: nothing is checked. */
  given?: () => import('@/lib/documents/givenFigures').GivenWords;
  /** For each document this run made, the figures it holds that the run was never given: the final answer says so once. */
  unsourced?: Map<string, string[]>;
  /** The latest independent check of this run's result (independentTests/round.ts). */
  independent?: import('../independentTests/round').IndependentState;
  /** The list for that check, made while the work goes on (independentTests/ahead.ts). */
  checkAhead?: import('../independentTests/ahead').CheckAhead;
  /** A run the harness makes itself (a check after the last edit): nothing it would need approval for is asked; it is refused instead. */
  nothingAsked?: boolean;
  /** A comparison run (the examples panel): nobody is there to answer, so nothing is parked for the person; what would need an answer is refused at once. */
  nobodyAnswers?: boolean;
  /** What this run's result will be checked for, agreed before the work began (independentTests/brief.ts). */
  agreedPoints?: import('../independentTests/tester').Point[];
  /** A goal's own record of what its tools returned, which summing up the conversation does not touch. */
  goalEvidence?: import('../goalEvidence').GoalEvidence;
  /** An ordinary run's calls, handed to the goal if the run becomes one. */
  beforeGoal?: import('../goalEvidence').GoalEvidence;
  /** The person was told that changes in this folder cannot be listed. */
  noGitTold?: boolean;
  /** What the goal is held to: its document, checks and rounds. */
  mission?: import('../mission/mission').Mission;
  /** Turns this ordinary run into one that works until a goal is met. Absent where that is not possible. */
  startMission?: (goal: string, doneWhen: string[]) => Promise<string>;
  /** Throwaway files this run wrote under .agent/scratch/ (shared with its helpers); deleted when the run ends. */
  scratchFiles?: Set<string>;
  /** New files that were refused once as looking like throwaway checks; writing one again keeps it in the project. */
  scratchNoticed?: Set<string>;
  /** Start-of-run state of files a command put back as they were, which left the ledger. */
  restoredStarts?: Map<string, { content: string; existed: boolean }>;
  /** A file being written as the model's plain replies (create_files with more: true): the loop appends each reply to it. */
  /**
   * A file being written as plain replies. `held` is a reply whose first line was not a path, kept until the model names
   * its file (re-bench sys16 lost two such replies of 13,000 characters each). `queue` holds the files listed in the same
   * create_files call whose text follows this one's, in order.
   */
  longWrite?: { path: string; reason: string; replies: number; /** Lines in the file after the last reply, and replies in a row that added none. */ lines?: number; quiet?: number; /** A rewrite: the file keeps its text until the first new text arrives, which replaces it. */ replace?: true | /** Only when what comes is the file again; anything else goes after what it holds. */ 'if-again'; /** The rewrite so far. The file keeps its old text until this is ended, so a run stopped in the middle leaves a whole file. */ draft?: string; /** What the file held when this write began. */ over?: string; /** Short unmarked replies in a row, none of them added. */ remarks?: number; held?: { text: string; finished: boolean; tries?: number; attempts?: number }; queue?: Array<{ path: string; reason: string; replace?: true | 'if-again'; draft?: string; over?: string }> };
  /** The write that ended because the model only talked. Its text often comes in the very next reply, and is then taken. */
  stoppedWrite?: CodeAgentContext['longWrite'];
  /** Rewrites that stopped before their end line, by file: create_files with that path and no content goes on with one. */
  writeDrafts?: Map<string, { text: string; /** What the file held when the rewrite began: a file changed since is not what the draft was written for. */ over?: string }>;
  /** Files whose plain-text write stopped without its end line. Named on later writes until each is added to. */
  unfinishedFiles?: Set<string>;
  /** Files whose text did not come as plain replies, with how often a call without the text was turned back since. Such a file is sent with its text. */
  textInCall?: Map<string, number>;
  /**
   * File text from plain replies whose file was never named. It becomes the start of the next file create_files makes
   * without content, so a whole reply is not lost for a missing path line (re-bench sys19: 77,000 characters).
   */
  heldWrite?: { text: string; finished: boolean };
  spendMeter?: import('../spendMeter').SpendMeter;
  /** Counts mutations made by a subagent against the parent run's mutation budget (audit TL-1). */
  chargeMutations?: (count: number) => void;
  /** How much one read_file may return, sized by the loop to the model's context window. */
  readOutputCap?: number;
  /** Set by the loop that owns this run's mutation budget: true once no further mutation is allowed (audit M2). */
  mutationBudgetExhausted?: () => boolean;
  /** Set on a helper's context: true once the parent's mutation budget is spent, so the helper stops too (audit M2). */
  parentMutationBudgetExhausted?: () => boolean;
  /** Set on a helper's context: called after each mutation the helper makes, to charge the parent live (audit M2). */
  onMutationCharged?: () => void;
  /** Set on a helper's context: the only tools it may run. Enforced at dispatch, not only offered (audit M1, T-S4). */
  /** Set for a turn in which only these tools run: a writer that has looked long enough (CodeAgentLoopOptions.writeBy). */
  writeNow?: ReadonlySet<string>;
  /** Set for a helper's last turn: the one tool that ends it. A model calls others from memory even when only this one is offered. */
  lastTool?: string;
  allowedToolNames?: ReadonlySet<string>;
  onBeforeCompact?: () => Promise<void>;
  userHooks?: import('../userHooks').UserHooksConfig;
  /** The custom agents the model may start with spawn_subagent {agent}. Set in a trusted workspace. */
  customAgents?: import('../customAgents').CustomAgent[];
  planSnapshotHash?: string;
}
