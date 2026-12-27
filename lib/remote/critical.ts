import { decideShellCommand } from '@/lib/code-space/runtime/shell/policy';
import { createDefaultToolRegistry } from '@/lib/code-space/runtime/toolRegistry';
import { isServerQuestion } from '@/lib/code-space/runtime/mcp/serverQuestion';
import type { ParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';

/** Changes that stay in the project and can be undone from its checkpoints. */
const IN_THE_PROJECT = new Set(['edit_file', 'create_files', 'create_directory', 'propose_patch', 'apply_patch', 'restore_checkpoint', 'run_validation_matrix', 'job_kill', 'stop_subagent', 'exit_plan_mode', 'propose_memory_update']);

let registry: ReturnType<typeof createDefaultToolRegistry> | undefined;

/**
 * Whether a waiting request needs the passkey again before a phone may approve it: anything that leaves the project, acts
 * as the person, or that this code does not know. The list is of what is *not* critical, so a new tool is until someone says otherwise.
 */
export function isCritical(call: Pick<ParkedToolCall, 'name' | 'input' | 'everyTime' | 'setup' | 'yours' | 'cwd'>, root: string | null): boolean {
  // Nothing is allowed by it: it says the person has done their part.
  if (call.yours) return false;
  // A question is answered with the words the person types, and grants nothing.
  if (isServerQuestion(call.name)) return false;
  if (call.everyTime || call.setup) return true;
  if (call.name === 'run_command') {
    const command = call.input.command;
    // Judged on its words alone: a sandbox may be off by the time it runs.
    return typeof command !== 'string' || !root || decideShellCommand(command, { root, cwd: call.cwd }).verdict !== 'allow';
  }
  const risk = (registry ??= createDefaultToolRegistry()).get(call.name)?.riskLevel;
  return risk !== 'safe' && !IN_THE_PROJECT.has(call.name);
}
