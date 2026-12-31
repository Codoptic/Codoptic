/**
 * Browser and screen steps run as jobs (jobs.ts). A step holds the browser or the screen while it runs: the next one waits and says
 * what it waits for, Stop stops the running step and frees the hold, and a crash frees it too. A step is never repeated on its own
 * after a restart, so it is saved as unsafe to repeat.
 */
import type { TicTool, ToolOutcome } from './tool';
import { startJob, waitForJobEnd, type JobHold } from './jobs';

/** The tool, with each call run as a job that holds the browser or the screen while it works. */
export function asHeldJob(tool: TicTool, hold: JobHold): TicTool {
  return {
    ...tool,
    async run(input, context) {
      let outcome: ToolOutcome | undefined;
      let failure: string | undefined;
      let thrown: unknown;
      const label = hold === 'browser' ? 'Browser' : 'Screen';
      const job = await startJob(context.ticId, {
        name: `${label}: ${tool.spec.name.replace(/_/g, ' ')}`,
        kind: hold === 'browser' ? 'browser' : 'task',
        holds: hold,
        safe: false,
        run: async (run) => {
          // The step stops when either the turn or the job is stopped.
          const signal = context.signal ? AbortSignal.any([context.signal, run.signal]) : run.signal;
          try {
            outcome = await tool.run(input, { ...context, signal });
          } catch (error) {
            thrown = error;
            failure = `${label}: ${tool.spec.name.replace(/_/g, ' ')} failed: ${(error instanceof Error ? error.message : 'unknown error').slice(0, 160)}`;
            return { state: 'failed', summary: failure };
          }
          // A stopped step is marked stopped by the job runner, whatever this returns.
          return { state: outcome.failed ? 'failed' : 'done', summary: outcome.text.slice(0, 200) };
        },
      });
      await waitForJobEnd(job.id);
      if (outcome) return outcome;
      // A crash is passed on as the tool's own error, as it would be without the job.
      if (thrown !== undefined) throw thrown;
      return { text: failure ?? 'Stopped before it finished. Nothing more was done.', failed: Boolean(failure) };
    },
  };
}
