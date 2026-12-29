import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import type { NeedItem } from './types';

/**
 * Items the person waved away from "Needs you", by id, with the `at` they had then. A dismissed item comes back only when
 * something new happens to it: its `at` moves on. Kept on this Mac, in its own small file.
 */
const KEEP = 500;

const file = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'needs-you-dismissed.json');

export async function dismissedMap(): Promise<Record<string, number>> {
  try {
    const parsed = JSON.parse(await fs.readFile(file(), 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
  } catch {
    return {};
  }
}

/** True while the item is the one the person dismissed, or an older state of it. */
export const isDismissed = (item: Pick<NeedItem, 'id' | 'at'>, map: Record<string, number>): boolean => map[item.id] !== undefined && item.at <= map[item.id]!;

/** Waves an item away. Only items that can be waved away are accepted; the rest must be answered or opened. */
export async function dismiss(id: string, at: number): Promise<void> {
  const map = await dismissedMap();
  map[id] = Math.max(map[id] ?? 0, at);
  const kept = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, KEEP);
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await writeFileAtomic(file(), JSON.stringify(Object.fromEntries(kept)), 0o600);
}
