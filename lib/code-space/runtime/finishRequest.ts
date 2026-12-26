import { processShared } from '@/lib/processShared';
import { enqueueSteer } from './steerQueue';

/**
 * "Stop after this step": the agent leaves the work in order and says where it stands. A goal needs this mark as well,
 * because its check would find the work unfinished and send the agent straight back.
 */
const asked = processShared('run.finish', () => new Set<string>());

export function requestFinish(runId: string): void {
  asked.add(runId);
  enqueueSteer(runId, 'Finish only the step you are on. Leave the project in a working state and start nothing new. Then stop, and tell me in a few sentences what is done and what is left.', 'steer');
}

/** True once: the run was asked to stop here. */
export const takeFinishRequest = (runId: string): boolean => asked.delete(runId);
