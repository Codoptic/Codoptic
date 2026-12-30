import type { ToolCall } from '@/lib/agent/providers';
import type { ToolExecutionResult } from './tools/context';
import type { WorkTracker } from './workTracker';

/**
 * Runs the bug fix's declared reproduction again after the last edit, when the run has not done so, and returns what to tell the
 * agent ('' when nothing ran). It goes through the same run_command path as the agent's own call, with nothing asked of the person:
 * a run that would need approval is refused, and is not counted.
 */
export async function rerunDeclaredReproduction(
  work: WorkTracker,
  callId: string,
  run: (call: ToolCall) => Promise<ToolExecutionResult>,
): Promise<string> {
  const command = work.reproductionToRerun();
  if (!command) return '';
  const input = { command, description: 'Run the declared reproduction again after the last edit' };
  const shown = await run({ id: `${callId}.reproduction`, name: 'run_command', input });
  // Only a run that happened counts: a refused or unrun command has no exit status.
  if (typeof shown.exitCode !== 'number') return `The declared reproduction \`${command}\` could not be run here: ${shown.content.split('\n')[0]?.slice(0, 240) ?? 'no result'}\n`;
  work.observe('run_command', input, shown, []);
  return `Ran the declared reproduction after your last edit: \`${command}\`\n${shown.content.slice(0, 3_000)}\n`;
}
