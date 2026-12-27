import os from 'node:os';
import path from 'node:path';

/** Hard caps on what a study reads. A refusal names the cap that was reached. */
export interface ReadLimits {
  /** App members listed (library code is never listed). */
  maxMembers: number;
  /** Library package.json summaries listed, separately from the app's members. */
  maxLibraryFiles: number;
  /** Entries visited in one listing, library folders included. */
  maxWalk: number;
  maxDepth: number;
  /** One member read in full. */
  maxFileBytes: number;
  /** One archive entry, checked against its declared size and again while inflating. */
  maxEntryBytes: number;
  /** Uncompressed over compressed size; above this an entry is refused as a possible zip bomb. */
  maxZipRatio: number;
  /** All bytes read in one extraction. */
  maxRunBytes: number;
  maxFacts: number;
  maxQuote: number;
  pageSize: number;
}

export const DEFAULT_LIMITS: ReadLimits = {
  maxMembers: 20_000,
  maxLibraryFiles: 3_000,
  maxWalk: 200_000,
  maxDepth: 24,
  maxFileBytes: 32 * 1024 * 1024,
  maxEntryBytes: 16 * 1024 * 1024,
  maxZipRatio: 100,
  maxRunBytes: 512 * 1024 * 1024,
  maxFacts: 5_000,
  maxQuote: 300,
  pageSize: 50,
};

/** Codoptic's state folder: CODOPTIC_STATE_DIR when set (tests point it at a temporary folder), else ~/.codoptic. */
export function stateBase(): string {
  return process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
}

/** Where reverse-engineering records live: targets, evidence ledgers, specs and temporary copies. */
export function reverseDir(): string {
  return path.join(stateBase(), 'reverse');
}

/** The folder Codoptic's own REA install would use. Codoptic never creates or fills it. */
export function reaToolsDir(): string {
  return path.join(stateBase(), 'tools', 'rea');
}

const LIBRARY = /(^|\/)(node_modules|vendor|third[_-]?party|bower_components|licen[cs]es?)\//i;

/**
 * Code that is not the app's own: dependencies and vendored copies. Only their package.json is listed, as a summary.
 */
export function isLibraryPath(memberPath: string): boolean {
  return LIBRARY.test(memberPath);
}

/** True when `candidate` is `root` or inside it, judged by the resolved path only. */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * A member name from an archive or folder as a safe relative POSIX path, or null when it would escape
 * (absolute, drive letter, backslash, NUL, or a `..` segment). This is the zip-slip check.
 */
export function safeMemberPath(name: string): string | null {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return null;
  const parts = name.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.includes('..')) return null;
  return parts.join('/');
}
