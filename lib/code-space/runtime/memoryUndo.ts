import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CodeSpaceUndo } from '@/lib/code-space/core';
import { isRealPathInside } from './filePaths';
import { applyMemoryProposal, normalizeMemoryPath } from './memoryManager';

/** How long a saved or forgotten memory can be undone. Matches Tic's undo window. */
export const MEMORY_UNDO_MS = 10_000;

interface Offer {
  token: string;
  root: string;
  path: string;
  /** The memory's text before the change; null when it did not exist. */
  before: string | null;
  /** The memory's text the change left; null after a Forget. */
  after: string | null;
  expiresAt: number;
  label: string;
}

/** One store for the whole server, so a hot reload does not lose the offers a person can still undo. */
const store = globalThis as typeof globalThis & { __codeSpaceMemoryUndo?: Map<string, Offer> };
const offers = (store.__codeSpaceMemoryUndo ??= new Map<string, Offer>());

export type MemoryUndoResult = { ok: true; path: string } | { ok: false; why: string };

/** Read one memory as text, or null when it is not there. */
export async function readMemoryText(root: string, memoryPath: string): Promise<string | null> {
  const normalized = normalizeMemoryPath(memoryPath);
  if (!normalized) return null;
  return fs.readFile(path.join(root, normalized), 'utf8').catch(() => null);
}

/** A newer change to the same memory replaces the older Undo, and expired offers are dropped as new ones arrive. */
function offer(root: string, memoryPath: string, before: string | null, after: string | null, label: string): CodeSpaceUndo {
  const now = Date.now();
  for (const [token, item] of offers) if (item.expiresAt < now - MEMORY_UNDO_MS || (item.root === root && item.path === memoryPath)) offers.delete(token);
  const token = randomBytes(16).toString('hex');
  const expiresAt = now + MEMORY_UNDO_MS;
  offers.set(token, { token, root, path: memoryPath, before, after, expiresAt, label });
  return { token, label, expiresAt, path: memoryPath };
}

/**
 * Saves a memory the way the agent does, and offers to undo it when the text really changed. Returns the offer for the
 * tool row to show, and nothing when there was nothing to undo.
 */
export async function saveMemoryWithUndo(root: string, proposal: { path: string; content: string; reason?: string }): Promise<{ path: string; undo?: CodeSpaceUndo }> {
  const normalized = normalizeMemoryPath(proposal.path);
  if (!normalized) throw new Error('Invalid memory path.');
  const before = await readMemoryText(root, normalized);
  await applyMemoryProposal(root, { ...proposal, path: normalized });
  const after = await readMemoryText(root, normalized);
  if (after === null || before === after) return { path: normalized };
  const label = before === null ? `Saved memory ${normalized}` : `Changed memory ${normalized}`;
  return { path: normalized, undo: offer(root, normalized, before, after, label) };
}

/** Forgets one memory and offers to bring its exact text back for the undo window. */
export async function forgetMemory(root: string, memoryPath: string): Promise<{ ok: true; path: string; undo: CodeSpaceUndo } | { ok: false; why: string }> {
  const normalized = normalizeMemoryPath(memoryPath);
  if (!normalized) return { ok: false, why: 'That is not a memory path.' };
  const absolute = path.join(root, normalized);
  if (!(await isRealPathInside(root, absolute))) return { ok: false, why: 'That is not a memory path.' };
  const before = await readMemoryText(root, normalized);
  if (before === null) return { ok: false, why: 'That memory is not there.' };
  await fs.unlink(absolute);
  return { ok: true, path: normalized, undo: offer(root, normalized, before, null, `Forgot memory ${normalized}`) };
}

/**
 * Undoes one saved or forgotten memory, once, inside its window. It only acts when the memory still holds the text the change
 * left, so a newer edit is never overwritten. The offer is looked up within the project it was made in.
 */
export async function undoMemoryChange(root: string, token: string): Promise<MemoryUndoResult> {
  const item = offers.get(token);
  if (!item || item.root !== root) return { ok: false, why: 'That can no longer be undone.' };
  if (Date.now() > item.expiresAt) return { ok: false, why: 'Too late to undo. It stays as it is.' };
  offers.delete(token);
  const now = await readMemoryText(root, item.path);
  if (now !== item.after) return { ok: false, why: 'It changed since, so it stays as it is.' };
  if (item.before === null) {
    await fs.unlink(path.join(root, item.path)).catch(() => undefined);
  } else {
    await applyMemoryProposal(root, { path: item.path, content: item.before });
  }
  return { ok: true, path: item.path };
}
