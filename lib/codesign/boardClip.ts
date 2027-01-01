/**
 * The last thing copied (boards or elements), kept in this browser's local storage so a paste works in another design and after
 * a reload. Pictures are not stored here: the copy names which design and which pictures it used, and the paste copies the
 * files from that design. Read back as data, then checked by the same rules as any change.
 */
import type { Board, DesignElement } from './types';

export const CLIP_KEY = 'codesign.boardClip';
/** A copy is refused when its stored text would be larger than this, so one copy cannot fill the browser's storage. */
export const CLIP_MAX_CHARS = 4_000_000;
const MAX_BOARDS = 40;
const MAX_ELEMENTS = 400;

export interface ClipAsset { name: string; mime: string }
export interface Clip {
  /** The design the copy came from, and the board it was taken from (for elements). */
  fromDesign: string;
  fromBoard: string;
  boards: Board[];
  elements: DesignElement[];
  /** The pictures and fonts the copy uses, by their id in the design they came from. */
  assets: Record<string, ClipAsset>;
}

export type WriteResult = { ok: true } | { ok: false; why: 'too-big' | 'blocked' };

function isBoard(value: unknown): value is Board {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as Partial<Board>;
  const root = b.root as Partial<DesignElement> | undefined;
  return typeof b.id === 'string' && typeof b.name === 'string' && typeof b.w === 'number' && typeof b.h === 'number'
    && typeof root === 'object' && root !== null && typeof root.id === 'string' && typeof root.tag === 'string' && Array.isArray(root.children);
}

function isElement(value: unknown): value is DesignElement {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Partial<DesignElement>;
  return typeof e.id === 'string' && typeof e.tag === 'string' && Array.isArray(e.children);
}

/** Stores a copy. Returns why it could not be kept, so the person is told rather than finding nothing to paste later. */
export function writeClip(clip: Clip, storage: Pick<Storage, 'setItem'> | null = safeStorage()): WriteResult {
  if (!storage) return { ok: false, why: 'blocked' };
  const text = JSON.stringify({ v: 2, ...clip, boards: clip.boards.slice(0, MAX_BOARDS), elements: clip.elements.slice(0, MAX_ELEMENTS) });
  if (text.length > CLIP_MAX_CHARS) return { ok: false, why: 'too-big' };
  try {
    storage.setItem(CLIP_KEY, text);
    return { ok: true };
  } catch {
    return { ok: false, why: 'blocked' };
  }
}

/** The last copy, or null when nothing is stored or the stored copy cannot be read. */
export function readClip(storage: Pick<Storage, 'getItem'> | null = safeStorage()): Clip | null {
  if (!storage) return null;
  try {
    const raw = JSON.parse(storage.getItem(CLIP_KEY) ?? 'null') as Partial<Clip> & { v?: unknown } | null;
    if (!raw || raw.v !== 2 || typeof raw.fromDesign !== 'string' || typeof raw.fromBoard !== 'string' || !Array.isArray(raw.boards) || !Array.isArray(raw.elements)) return null;
    const assets = typeof raw.assets === 'object' && raw.assets !== null ? raw.assets : {};
    return {
      fromDesign: raw.fromDesign,
      fromBoard: raw.fromBoard,
      boards: raw.boards.filter(isBoard).slice(0, MAX_BOARDS),
      elements: raw.elements.filter(isElement).slice(0, MAX_ELEMENTS),
      assets: assets as Clip['assets'],
    };
  } catch {
    return null;
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
