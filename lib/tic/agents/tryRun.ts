/**
 * Runs one example of an agent through the real loop, in a throwaway Tic with no agent and no history. The model chooses its
 * own calls, as it would in a scheduled run. The tools it is given are the agent's own, already wrapped by the try so that
 * a read runs and anything else is only recorded. The throwaway Tic is deleted after the example, whatever happened.
 */
import { runTic } from '../loop';
import type { TicModel } from '../loop';
import type { TicTool } from '../tool';
import { removeTic, saveTic } from '../store';

export async function runExampleThroughLoop(args: { instruction: string; tools: readonly TicTool[]; model: TicModel; private: boolean; now?: () => number }): Promise<string> {
  const sandbox = await saveTic({ name: 'Try run', colour: 'blue', about: '' });
  try {
    const entry = await runTic(sandbox.id, { text: args.instruction, via: 'routine', ...(args.private ? { private: true } : {}) }, { tools: [...args.tools], model: args.model, ...(args.now ? { now: args.now } : {}) });
    return entry?.text ?? 'No answer.';
  } finally {
    await removeTic(sandbox.id).catch(() => undefined);
  }
}
