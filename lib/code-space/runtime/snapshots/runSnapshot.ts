import { captureSnapshot } from './shadowGit';
import type { AgentEventType } from '../events';

/**
 * Take the snapshot a run's rewind goes back to. Off under the test runner unless asked for, and off with
 * CODE_SPACE_SNAPSHOTS=off. A slow capture is abandoned after 20 s so a large project never holds a run up; the
 * capture itself keeps going in the background and its result is still recorded.
 */
const START_BUDGET_MS = 20_000;

export function snapshotsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.CODE_SPACE_SNAPSHOTS ?? '').toLowerCase();
  if (value === 'off' || value === '0' || value === 'false') return false;
  if (value === 'on' || value === '1' || value === 'true') return true;
  return !env.VITEST;
}

export async function takeRunSnapshot(
  root: string,
  runId: string,
  prompt: string,
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>,
): Promise<void> {
  if (!snapshotsEnabled()) return;
  try {
    const label = prompt.replace(/\s+/g, ' ').trim().slice(0, 80) || 'prompt';
    const capture = captureSnapshot(root, { runId, label });
    const outcome = await Promise.race([capture, new Promise<null>((resolve) => setTimeout(() => resolve(null), START_BUDGET_MS).unref?.())]);
    if (!outcome) {
      await emitRuntime('snapshot.skipped', { runId, reason: 'The snapshot is taking too long, so this prompt runs without waiting for it.' });
      return;
    }
    if (outcome.ok) await emitRuntime('snapshot.created', { runId, snapshotId: outcome.snapshot.id, files: outcome.snapshot.files, skippedLarge: outcome.snapshot.skippedLarge });
    else await emitRuntime('snapshot.skipped', { runId, reason: outcome.reason });
  } catch {
    // A snapshot problem must never fail a run.
  }
}
