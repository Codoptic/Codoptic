import { processShared } from '@/lib/processShared';
import { checksIn } from '../commandProof';
import type { Evidence } from './journal';

/**
 * The commands a conversation ran, with their exit status, as the run recorded them. A journal record that claims a test
 * result is accepted only when a command in this list backs it. In memory: a restart starts a fresh record, and the rounds
 * already in the journal keep the evidence they attached.
 */
const KEPT = 200;
const runs = processShared('loopJournal.evidence', () => new Map<string, Evidence[]>());

export function noteRunCommand(sessionId: string, command: string, exitCode: number | null, at = Date.now()): void {
  const list = runs.get(sessionId) ?? [];
  list.push({ command: command.slice(0, 500), exitCode, at });
  if (list.length > KEPT) list.splice(0, list.length - KEPT);
  runs.set(sessionId, list);
}

/** Records a line that ran: each test, build or lint run in it with its own exit code, or the line itself when it holds none. */
export function noteRunLine(sessionId: string, run: Parameters<typeof checksIn>[0], root?: string | null): void {
  const checks = checksIn(run, root);
  for (const item of checks.length ? checks : [{ command: run.line, exitCode: run.exitCode }]) noteRunCommand(sessionId, item.command, item.exitCode);
}

/** The commands that ran at or after `since`, oldest first. */
export function commandsSince(sessionId: string, since: number): Evidence[] {
  return (runs.get(sessionId) ?? []).filter((item) => item.at >= since);
}

export function forgetRunCommands(sessionId: string): void {
  runs.delete(sessionId);
}
