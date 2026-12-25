import { readRunRecord } from './runIndex';

/**
 * The project folder the server itself recorded for a run when it started (audit H2). An approval must act on this root,
 * never on a root the model supplied in the call's input.
 */
export async function projectRootForRun(runId: string): Promise<string | null> {
  return (await readRunRecord(runId, () => true))?.projectRoot ?? null;
}
