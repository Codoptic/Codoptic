/**
 * Steps of one kind in a row are one line with a count ("File write, 34 times"), not 34 lines. The count says how many ran, how
 * many did not work, and whether any is still running. A single step reads as it always did.
 */
import { toolWords } from './labels';

/** How one step stands: running now, finished, failed, or stopped before it finished. */
export type StepStatus = 'running' | 'done' | 'failed' | 'stopped';

/** How a step's status reads after its name: "Searched email, done". */
export const STEP_WORDS: Record<StepStatus, string> = { running: 'in progress', done: 'done', failed: 'did not work', stopped: 'stopped' };

/** A step as the lists show it: the tool's name and its status. Never what the tool read or wrote. */
export interface StepView {
  id?: string;
  tool: string;
  status: StepStatus;
  /** Words under a running step, such as what a server call waits for. */
  note?: string;
}

export interface StepGroup {
  tool: string;
  count: number;
  failed: number;
  status: StepStatus;
  steps: StepView[];
}

/** Joins each run of the same tool, in order, into one group. */
export function groupSteps(steps: readonly StepView[]): StepGroup[] {
  const groups: StepGroup[] = [];
  for (const step of steps) {
    const last = groups[groups.length - 1];
    if (last && last.tool === step.tool) {
      last.steps.push(step);
    } else {
      groups.push({ tool: step.tool, count: 0, failed: 0, status: 'done', steps: [step] });
    }
  }
  return groups.map((group) => {
    const failed = group.steps.filter((step) => step.status === 'failed').length;
    const running = group.steps.some((step) => step.status === 'running');
    const stopped = group.steps.some((step) => step.status === 'stopped');
    const status: StepStatus = running ? 'running' : failed ? 'failed' : stopped ? 'stopped' : 'done';
    return { ...group, count: group.steps.length, failed, status };
  });
}

/** The line for one group: "Searched email, done" for one step, "File write, 34 times, 2 did not work" for many. */
export function groupLabel(group: StepGroup): string {
  if (group.count === 1) return `${toolWords(group.tool)}, ${STEP_WORDS[group.status]}`;
  const parts = [`${toolWords(group.tool)}, ${group.count} times`];
  if (group.failed) parts.push(`${group.failed} did not work`);
  else if (group.status === 'running') parts.push(STEP_WORDS.running);
  else if (group.status === 'stopped') parts.push(STEP_WORDS.stopped);
  return parts.join(', ');
}
