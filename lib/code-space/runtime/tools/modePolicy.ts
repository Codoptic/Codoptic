import { isReadOnlyTool } from '../toolBudget';
import { ASK_MODE_TOOL_SPECS } from './specs';

/**
 * Server-side enforcement of the read-only modes.
 *
 * Offering a short tool list to the model is not a boundary: a hallucinated or injected
 * `edit_file` / `run_command` call still reaches the executor. Ask mode may use the ask list;
 * plan mode may use read-only tools plus the two plan terminals, never `exit_plan_mode`
 * (the user, not the model, ends planning by pressing Build on the finished plan).
 */
const ASK_ALLOWED = new Set(ASK_MODE_TOOL_SPECS.map((spec) => spec.name));

export type PermissionMode = 'ask' | 'plan' | 'code' | undefined;

/** The tools a code reviewer or its checker answers with. They record a finding in memory and touch nothing. */
const REVIEW_ANSWERS = new Set(['report_findings', 'rule_on_findings']);

export function blockedByMode(toolName: string, mode: PermissionMode, reviewer = false): string | null {
  if (mode === 'ask' && !ASK_ALLOWED.has(toolName) && !(reviewer && REVIEW_ANSWERS.has(toolName))) {
    return `${toolName} is not available in Ask mode (read-only). Answer from what you can read, or tell the user to switch to Code mode.`;
  }
  if (mode === 'plan') {
    if (toolName === 'exit_plan_mode') {
      return 'Plan mode ends when you call write_plan_artifact; the user approves the plan with Build. Do not try to leave plan mode yourself.';
    }
    if (!isReadOnlyTool(toolName)) {
      return `${toolName} is not available in Plan mode (read-only). Finish exploring, then call write_plan_artifact.`;
    }
  }
  return null;
}
