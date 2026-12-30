import type { ToolImage } from '@/lib/agent/providers/types';
import type { CodeSpaceAgentMode } from './agentModes';

export interface CodeSpacePromptOptions {
  /** The short label the conversation shows for this message, when the message itself is a command (a workflow's resume). */
  shownAs?: string;
  modeOverride?: CodeSpaceAgentMode;
  buildPlanPath?: string;
  agentPrompt?: string;
  /** Pictures attached to this prompt, base64 with their sniffed type. Sent with the run, never stored in the chat. */
  images?: ToolImage[];
  /** Text, source and PDF files attached to this prompt, base64. */
  files?: { name: string; data: string }[];
  /** Send a plan back with comments: the run revises `basePlanPath` (see planVersions.ts). */
  planRevision?: { basePlanPath: string; comments: string; stepIndex?: number; stepTitle?: string };
  /** Run in the conversation's own copy of the project, on its own branch. */
  ownCopy?: boolean;
  /** The branch that own copy starts from, so it is stacked on that branch. */
  copyFrom?: string;
  /** The Idempotency-Key of a request sent again: the server refuses it if the earlier copy already arrived. */
  idempotencyKey?: string;
}

export function appendInstructionToPrompt(prompt: string, instruction?: string | null): string {
  const trimmedInstruction = instruction?.trim();
  if (!trimmedInstruction) return prompt;

  // Motivation vs Logic: Code Space should honor user-specific coding preferences without forcing every caller to duplicate prompt stitching, so we keep the merge rule in one reusable helper.
  return [prompt, '', 'Additional instruction for user customization:', trimmedInstruction].join('\n');
}

export function buildPlanImplementationPrompt(filePath: string): string {
  return [
    `Build from the approved plan at ${filePath}.`,
    '',
    'Read that plan artifact first and treat it as the source of truth for the implementation goal.',
    'Build only this plan. Other files in the plans folder and earlier requests in this conversation are separate work: leave them alone, even when they look unfinished.',
    'If the plan contains a "New Implementations" section, create that manifest first with create_files/create_directory before modifying existing files.',
    'Before proposing edits, gather the target files plus related imports, tests, docs, configs, and runtime surfaces so the patch is grounded in current workspace evidence.',
    'Use Code mode to create concrete reviewable file changes through the patch pipeline instead of returning only an advisory summary. For scratch-project plans, create real project files in coherent batches, then validate the runnable path.',
    'Run the detected validation strategy when available, inspect failures, make bounded repair attempts for failures caused by the change, and finish with verified changes or a needs_review summary with exact blockers.',
    'If the plan is outdated or conflicts with the current workspace, explain the conflict and make the smallest safe adjustment instead of generating another plan.',
  ].join('\n');
}

/**
 * The path in "Build from the approved plan at <path>". Only a file that looks like a plan artifact is
 * accepted: relative, inside the project, with a .md/.markdown/.json/.txt extension. Ordinary prose such as
 * "a plan at least for auth" or "plan at 5pm" used to yield "least" / "5pm?", which then blocked the run as
 * a missing plan artifact, and "../../etc/passwd" was passed through as a candidate path.
 */
export function extractBuildPlanPath(prompt: string): string | null {
  const match = prompt.match(/\bplan at\s+([^\s]+)/i);
  const candidate = match?.[1]?.replace(/^[`'"(]+/, '').replace(/[`'"),;:!?.]+$/g, '');
  if (!candidate) return null;
  const normalized = candidate.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.split('/').some((segment) => segment === '..' || segment === '')) return null;
  if (!/\.(md|markdown|json|txt)$/i.test(normalized)) return null;
  return normalized;
}
