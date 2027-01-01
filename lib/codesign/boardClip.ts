/**
 * The boards last copied, kept in this browser's local storage so a paste works in another design and after a reload. The
 * boards are read back as data and checked by the same `board.add` rules as any change, so a damaged copy is refused there.
 */
import type { Board, DesignElement } from './types';

export const CLIP_KEY = 'codesign.boardClip';
/** Stored boards are limited, so one copy cannot fill the browser's storage. */
const MAX_BOARDS = 40;

function isBoard(value: unknown): value is Board {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as Partial<Board>;
  const root = b.root as Partial<DesignElement> | undefined;
  return typeof b.id === 'string' && typeof b.name === 'string' && typeof b.w === 'number' && typeof b.h === 'number'
    && typeof root === 'object' && root !== null && typeof root.id === 'string' && typeof root.tag === 'string' && Array.isArray(root.children);
}

/** Copied boards, as they are stored. Nothing is stored for an empty copy. */
export function writeClip(boards: Board[], storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): boolean {
  if (!storage) return false;
  try {
    if (!boards.length) storage.removeItem(CLIP_KEY);
    else storage.setItem(CLIP_KEY, JSON.stringify({ v: 1, boards: boards.slice(0, MAX_BOARDS) }));
    return true;
  } catch {
    return false;
  }
}

/** The boards last copied, or none when nothing is stored or the stored copy cannot be read. */
export function readClip(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Board[] {
  if (!storage) return [];
  try {
    const raw = JSON.parse(storage.getItem(CLIP_KEY) ?? 'null') as { v?: unknown; boards?: unknown } | null;
    if (!raw || raw.v !== 1 || !Array.isArray(raw.boards)) return [];
    return raw.boards.filter(isBoard).slice(0, MAX_BOARDS);
  } catch {
    return [];
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
