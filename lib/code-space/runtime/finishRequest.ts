import { processShared } from '@/lib/processShared';
import { enqueueSteer } from './steerQueue';

/**
 * "Stop after this step": the agent leaves the work in order and says where it stands. The message alone is not enough: a
 * live run read it and worked on for 25 more replies (26 Dec 2026). So the loop counts the turns from here, closes the tools
 * after a few, and takes the next reply as the last. A goal's check is skipped too: it would send the agent straight back.
 */
const asked = processShared('run.finish', () => new Set<string>());

export function requestFinish(runId: string): void {
  asked.add(runId);
  // With too many messages waiting the words are left out; the mark alone still stops the run.
  try {
    enqueueSteer(runId, 'Finish only the step you are on. Leave the project in a working state and start nothing new. Then stop, and tell me in a few sentences what is done and what is left.', 'steer');
  } catch {
    // Nothing to do: see above.
  }
}

/** Whether this run was asked to stop, without taking the mark away. */
export const finishRequested = (runId: string): boolean => asked.has(runId);

/** True once: the run was asked to stop here. */
export const takeFinishRequest = (runId: string): boolean => asked.delete(runId);
