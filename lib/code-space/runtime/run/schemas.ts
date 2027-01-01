import { z } from 'zod';
import { asOutsideAgent, type OutsideAgentId } from '@/lib/agents/outside/types';
import { ProviderIdSchema } from '@/lib/agent/providers/schema';
import { AutonomyLevelSchema } from '@/lib/code-space/domain';
import { type AgentSSEEvent } from '@/lib/code-space/agent/types';
import { DIAGRAM_ATTACHMENT_MAX_CHARS } from '@/lib/code-space/mentions/diagramMentions';
import { PicturesSchema } from '@/lib/code-space/images/pictures';
import { FILE_BYTES_MAX, FILE_COUNT_MAX } from '@/lib/remote/attachmentLimits';

export const EffortLevelSchema = z.enum(['off', 'low', 'medium', 'high']);

export const ResumeValidationRequestSchema = z.object({
  runId: z.string(),
  projectRoot: z.string(),
  projectName: z.string().optional().default(''),
  model: z.string().optional().default(''),
  providerId: ProviderIdSchema.optional().default('freerouter'),
  apiKey: z.string().optional().default(''),
  endpoint: z.string().optional(),
  /** The most changes the run may make, when the caller sets one. None otherwise. */
  maxToolCalls: z.number().int().min(1).optional(),
  thinking: z.boolean().optional(),
  effort: EffortLevelSchema.optional(),
  decision: z.enum(['confirm', 'cancel']).optional().default('confirm'),
  /** Files the person already kept or turned down one by one: they stay as they are on disk. */
  decided: z.array(z.string()).max(5_000).optional().default([]),
});

export type ResumeValidationRequest = z.infer<typeof ResumeValidationRequestSchema>;

export const RuntimeMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'tool']),
  content: z.string(),
});

/** A file or folder the user mentioned, or a saved diagram's DSL text (marked as data in the prompt). */
export const RuntimeAttachmentSchema = z.union([
  z.object({
    kind: z.enum(['file', 'folder']),
    relativePath: z.string().min(1),
    displayName: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('diagram'),
    displayName: z.string().min(1).max(120),
    dsl: z.string().min(1).max(DIAGRAM_ATTACHMENT_MAX_CHARS),
  }),
]);

/** Another coding agent on this Mac that does the work (lib/agents/outside). Codoptic's own agent when it is not set. */
export const RunAgentSchema = z.strictObject({
  id: z.custom<OutsideAgentId>((id) => Boolean(asOutsideAgent(id))),
  /** One of that agent's own models; its default when not set. */
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
});
export type RunAgent = z.infer<typeof RunAgentSchema>;

export const AgentRuntimeRequestSchema = z.object({
  sessionId: z.string(),
  projectRoot: z.string(),
  projectName: z.string(),
  messages: z.array(RuntimeMessageSchema).min(1),
  model: z.string().optional().default(''),
  providerId: ProviderIdSchema.optional().default('freerouter'),
  apiKey: z.string().optional().default(''),
  endpoint: z.string().optional(),
  /** Local models only: sampling temperature, and a context window to use instead of the automatic one. */
  localTemperature: z.number().min(0).max(2).optional(),
  localContextWindow: z.number().int().min(2_048).max(2_000_000).optional(),
  openTabs: z.array(z.string()).default([]),
  agent: RunAgentSchema.optional(),
  /** Work in the run's own copy of the project (a git worktree on its own branch), so another run in the same project does not clash. */
  ownCopy: z.boolean().optional(),
  /** The branch the run's own copy starts from, so the copy is stacked on it. The project folder stays on its own branch. */
  copyFrom: z.string().trim().min(1).max(200).optional(),
  /**
   * Set by a terminal or editor client (`codoptic exec`, the ACP server), which sends only the new message each time. The run
   * then continues the session's saved conversation: it is not a rewind, and the saved count goes up by one. The route keeps
   * this only for those clients (see app/api/code-space/agent/route.ts).
   */
  continuesSession: z.boolean().optional(),
  /** Folders besides the project that this run may read and edit, named by the CLI's --add-dir. */
  extraDirs: z.array(z.string().trim().min(1).max(1_000)).max(8).optional(),
  /** The final answer must be JSON matching this schema (`codoptic exec --json-schema`). */
  jsonSchema: z.record(z.string(), z.unknown()).optional(),
  mode: z.enum(['ask', 'plan', 'code']).optional().default('code'),
  /** The most changes the run may make, when the caller sets one (the CLI's --max-tool-calls). None otherwise. */
  maxToolCalls: z.number().int().min(1).optional(),
  autonomy: AutonomyLevelSchema.optional().default('auto_safe_tools'),
  /** Let the model think before each step, where it can. The one setting for how a run works; every run is thorough. */
  thinking: z.boolean().optional(),
  /** How hard the model thinks: off, low, medium or high (effort.ts). Wins over `thinking` when set. */
  effort: EffortLevelSchema.optional(),
  attachments: z.array(RuntimeAttachmentSchema).optional().default([]),
  /** Pictures the person attached to this prompt (up to five). The server sniffs each one; see lib/code-space/images/pictures.ts. */
  images: PicturesSchema.optional(),
  /** Text, source and PDF files attached to this prompt. Their bytes are checked in the runtime; see lib/remote/attachments.ts. */
  files: z.array(z.object({ name: z.string().min(1).max(260), data: z.string().min(1).max(Math.ceil(FILE_BYTES_MAX / 3) * 4) })).max(FILE_COUNT_MAX).optional(),
  /** Work until this condition holds (goal mode), for at most this many hours of working time. */
  goal: z.object({ condition: z.string().trim().min(1).max(40_000), maxHours: z.number().min(0.05).max(2160).optional() }).optional(),
  /** The conversation that started this run with start_run. */
  startedBy: z.string().max(200).optional(),
  /** Set when the conversation woke by itself: how many waits in a row, and how many of those changed no file. */
  wakes: z.object({ count: z.number().int().nonnegative(), quiet: z.number().int().nonnegative() }).optional(),
  /**
   * Nobody is watching the run (a scheduled run). An approval nobody answers is declined after the goal's approval time, and a
   * provider's stated wait is kept in full. Set by the scheduler, never inferred from the session id.
   */
  unattended: z.boolean().optional(),
  /** Plan mode only: revise this plan version with the person's comments (see planVersions.ts). */
  planRevision: z
    .object({
      basePlanPath: z.string().min(1).max(500),
      comments: z.string().trim().min(1).max(4_000),
      stepIndex: z.number().int().min(0).max(500).optional(),
      stepTitle: z.string().trim().max(300).optional(),
    })
    .optional(),
});

export type AgentRuntimeRequest = z.infer<typeof AgentRuntimeRequestSchema> & {
  /** What an app view left for the model. The runtime takes it out of the message itself; a client never sends it on its own. */
  appNote?: string;
};

export type AgentRuntimeEmit = (event: AgentSSEEvent) => void | Promise<void>;

/**
 * Build the full aggregated diff of every applied change for the pre-validation gate.
 * Prefers the real `git diff` when the repo is git-connected, and always appends a
 * ledger-derived unified diff for files git omits (e.g. newly created untracked files),
 * so the user reviews a complete picture. Falls back entirely to the change ledger when
 * there is no git repository.
 */
export interface DiffLedgerEntry {
  path: string;
  beforeContent: string;
  afterContent: string;
  deleted: boolean;
}
