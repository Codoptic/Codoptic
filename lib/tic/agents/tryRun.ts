/**
 * Runs one example of an agent through the real loop, in a throwaway Tic with no agent and no history. The model chooses its
 * own calls, as it would in a scheduled run. The tools it is given are the agent's own, already wrapped by the try so that
 * a read runs and anything else is only recorded. The throwaway Tic has a unique name, is hidden from the person's list,
 * is deleted after the example, and any left behind by a crash is swept at the next try.
 */
import { randomBytes } from 'node:crypto';
import { runTic } from '../loop';
import type { TicModel } from '../loop';
import type { TicTool } from '../tool';
import type { TicProfile } from '../types';
import { listTics, removeTic, saveTic } from '../store';

/** Throwaway Tics that a run is using right now. A throwaway Tic not in this set has been left behind. */
const running = new Set<string>();

/** The person's list shows every Tic except a throwaway one. */
export const isVisibleTic = (tic: TicProfile): boolean => tic.temporary !== true;

/** Removes throwaway Tics that no run is using: left behind by a crash or a quit. */
export async function sweepTryRuns(): Promise<void> {
  for (const tic of await listTics()) {
    if (tic.temporary === true && !running.has(tic.id)) await removeTic(tic.id).catch(() => undefined);
  }
}

export async function runExampleThroughLoop(args: { instruction: string; tools: readonly TicTool[]; model: TicModel; private: boolean; now?: () => number }): Promise<string> {
  await sweepTryRuns();
  // A unique name, so tries at the same time do not clash with each other or with a Tic the person has.
  const sandbox = await saveTic({ name: `Try run ${randomBytes(3).toString('hex')}`, colour: 'blue', about: '', temporary: true });
  running.add(sandbox.id);
  try {
    const entry = await runTic(sandbox.id, { text: args.instruction, via: 'routine', ...(args.private ? { private: true } : {}) }, { tools: [...args.tools], model: args.model, ...(args.now ? { now: args.now } : {}) });
    return entry?.text ?? 'No answer.';
  } finally {
    running.delete(sandbox.id);
    await removeTic(sandbox.id).catch(() => undefined);
  }
}
