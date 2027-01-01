import type { AttachedFile } from '@/lib/remote/attachmentLimits';
import type { CodeSpaceUndo } from '@/lib/code-space/core';
import type {
  AgentRunFeedEntry,
  CodeSpaceClarifyingQuestion,
  ImplementationContract,
  PatchHistoryEntry,
} from '@/lib/code-space/core';

export interface AgentStatusEvent {
  id: string;
  title: string;
  detail?: string;
  phase?: string;
  status?: 'running' | 'success' | 'error' | 'warning' | 'pending';
  createdAt: number;
  /** One button for the person, such as Sign in again. The href is an app page of this app, never a link from a tool result. */
  action?: { label: string; href: string };
  /** A measure card the person can start (propose_number_goal): the proposal only, nothing is started by it. */
  improve?: { settings: import('@/lib/code-space/runtime/goalStore').ImproveSettings; reason: string };
}

/** Why a run was not started although nothing is wrong with it: the caller can wait and send it again. */
/** model_unreachable: the model provider could not be reached at all, so the run stopped before doing anything. */
export type RunRefusal = 'project_busy' | 'run_limit' | 'model_unreachable';

export type AgentSSEEvent =
  /** `newMessage` starts a new assistant message (one per model turn) instead of extending the current one. */
  /** `whole`: from the run's log, the full text of one message so far. It replaces what the page already has of it. */
  | { type: 'text_delta'; delta: string; newMessage?: boolean; whole?: boolean }
  | { type: 'agent_reasoning_delta'; delta: string }
  | { type: 'agent_status'; status: AgentStatusEvent }
  | { type: 'run_feed_entry'; entry: AgentRunFeedEntry }
  | { type: 'structured_event'; event: import('@/lib/code-space/runtime').AgentEvent }
  | { type: 'plan_created'; items: string[] }
  | { type: 'plan_markdown_created'; filePath: string; content: string }
  | { type: 'clarifying_questions_created'; questions: CodeSpaceClarifyingQuestion[] }
  | { type: 'todo_created'; todo: { id: string; text: string; done: boolean } }
  | { type: 'todo_updated'; todoId: string; done: boolean }
  | { type: 'tool_start'; toolCallId: string; tool: string; input: unknown }
  /** A picture job a tool started, so the chat can show its line while it is made. Matched to the running call of that tool. */
  | { type: 'tool_job'; tool: string; jobId: string }
  | { type: 'tool_result'; toolCallId: string; tool: string; output: unknown; durationMs: number; error?: string; recoverable?: boolean; media?: { pictures?: string[]; links?: Array<{ uri: string; name: string }> }; undo?: CodeSpaceUndo; saved?: string[] }
  | { type: 'patch_history'; patch: PatchHistoryEntry }
  | { type: 'coverage_updated'; contract: ImplementationContract }
  | { type: 'diff_proposed'; diffId: string; filePath: string; oldContent: string; newContent: string; deleted?: boolean; explanation?: string; unifiedDiff?: string; autoApplied?: boolean; patchId?: string; batchId?: string; added?: number; removed?: number; hunks?: number }
  | { type: 'file_applied'; filePath: string; beforeContent: string; afterContent: string; deleted?: boolean; explanation?: string; unifiedDiff?: string; hash: string; patchId?: string; batchId?: string; added?: number; removed?: number; hunks?: number }
  | { type: 'terminal_chunk'; chunk: string; stream?: 'stdout' | 'stderr'; command?: string; toolCallId?: string }
  | { type: 'validation_result'; id: string; command: string; status: 'passed' | 'failed' | 'skipped'; output: string; durationMs?: number; artifactId?: string }
  | { type: 'lint_errors'; filePath: string; errors: Array<{ file: string; line: number; col: number; severity: 'error' | 'warning'; message: string; rule?: string }> }
  | {
      type: 'diff_confirmation_required';
      runId: string;
      sessionId: string;
      /** True only when the run is parked until POST /runs/validate; false when it is a review notice and validation already runs. */
      awaitingConfirmation: boolean;
      filesChanged: string[];
      files: Array<{ path: string; deleted: boolean; unifiedDiff: string }>;
      unifiedDiff: string;
      isGit: boolean;
      summary: string;
    }
  | { type: 'knowledge_graph_ready'; projectId: string; nodeCount: number; edgeCount: number; viewUrl: string; reportPath?: string; createdAt?: number }
  /** What was sent with the message this run answers, once it is kept on this Mac. */
  | { type: 'user_attachments'; files: AttachedFile[] }
  | { type: 'integration_review'; findings: Array<{ path: string; kind: string; message: string }> }
  | { type: 'supervisor_verdict'; status: 'verified' | 'needs_review'; blockers: string[] }
  | { type: 'agent_done'; summary: string; filesChanged: string[]; followUps?: string[] }
  | { type: 'agent_error'; message: string; recoverable: boolean; refusal?: RunRefusal; /** A busy project that is a git repository: a run can work in its own copy instead. */ offerOwnCopy?: boolean }
  | { type: 'tool_budget_warning'; used: number; max: number };

export type AgentMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string }
  | { role: 'system'; content: string }
  | { role: 'tool'; content: string };
