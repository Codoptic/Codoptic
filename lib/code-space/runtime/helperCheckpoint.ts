import { mkdir, rm, writeFile } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers';
import { processShared } from '@/lib/processShared';
import { CoalescedSave } from './coalescedSave';
import { helperPersistenceOn, retainedFileOf, type SavedRetainedHelper } from './helperRetain';

/**
 * Saves a running helper after each of its turns, so a restart or crash does not lose its work. The save is coalesced and
 * written whole (a temporary file, then a rename), runs after the turn has moved on, and never fails the turn.
 */

/** Helpers running in this process, so a restart's resume never takes one that is still live. */
const active = processShared('helperCheckpoint.active', () => new Set<string>());
const keyOf = (home: string, id: string) => `${home}/${id}`;

export function isHelperActive(home: string, id: string): boolean {
  return active.has(keyOf(home, id));
}

/** A process that died takes its active checkpoints with it. A test that simulates a restart within one process calls this first. */
export function forgetActiveCheckpoints(): void {
  active.clear();
}

export interface Checkpoint {
  /** Asks for a save and returns at once. */
  request(): void;
  /** The helper has ended. No checkpoint lands after this, and it resolves once a save already under way has finished. */
  close(): Promise<void>;
}

export function startCheckpoint(home: string, id: string, build: () => SavedRetainedHelper): Checkpoint {
  const key = keyOf(home, id);
  const file = retainedFileOf(home, id);
  active.add(key);
  let closed = false;
  const save = new CoalescedSave(async () => {
    // Off the turn's path: the write starts after the current turn has returned to the loop.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (closed || !helperPersistenceOn()) return;
    const temp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      const text = JSON.stringify({ ...build(), status: 'running' });
      if (closed) return;
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(temp, text);
      // Checked again, and renamed without an await in between: a final record written meanwhile is never overwritten.
      if (closed) {
        await rm(temp, { force: true });
        return;
      }
      renameSync(temp, file);
    } catch {
      // A failed save leaves the previous copy in place, and the helper carries on.
      await rm(temp, { force: true }).catch(() => undefined);
    }
  });
  return {
    request: () => {
      if (!closed) save.request();
    },
    close: () => {
      closed = true;
      active.delete(key);
      return save.settled();
    },
  };
}

/** Tool calls the saved conversation asked for that have no recorded result: what was in flight when the helper was cut off. */
export function unresolvedCalls(thread: readonly ChatMessage[]): Array<{ id: string; name: string; input?: Record<string, unknown> }> {
  const answered = new Set<string>();
  for (const message of thread) for (const result of message.toolResults ?? []) answered.add(result.toolCallId);
  const pending: Array<{ id: string; name: string; input?: Record<string, unknown> }> = [];
  for (const message of thread) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) if (!answered.has(call.id) && call.name !== 'attempt_completion') pending.push(call);
  }
  return pending;
}

/** The last thing the helper said, shortened: its last words, for the lead when it cannot be carried on. */
export function lastWords(thread: readonly ChatMessage[]): string {
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const message = thread[index]!;
    if (message.role === 'assistant' && message.content.trim()) return message.content.trim().slice(0, 300);
  }
  return '';
}

export function turnsOf(thread: readonly ChatMessage[]): number {
  return thread.filter((message) => message.role === 'assistant').length;
}

/** What a resumed helper is told first: its calls with no recorded result are to be checked, not repeated. */
export function resumeNote(pending: ReadonlyArray<{ name: string; input?: Record<string, unknown> }>): string {
  const head = 'The run was cut off while you worked, and you are going on from your last saved step. Your earlier conversation and reads still hold.';
  if (!pending.length) return head;
  const lines = pending.map((call) => {
    const about = typeof call.input?.path === 'string' ? call.input.path : typeof call.input?.command === 'string' ? call.input.command : '';
    return `- ${call.name}${about ? ` ${about.slice(0, 160)}` : ''}`;
  });
  return [
    head,
    'These tool calls had no recorded result, so they may or may not have run. Check their state first (read the file, or look at what the command changed) before you repeat any of them:',
    ...lines,
  ].join('\n');
}
