import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

/**
 * The conflict screen's file work: reads a conflicted file as it is on disk, splits out each conflict, renders the result of the
 * person's choices, and saves it. The file on disk is the authority; a save refuses when it has changed since it was shown.
 */

// No commit hooks run from here: this work is made by Codoptic, outside the agent's sandbox.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

export function gitIn(root: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync('git', hardenGitArgs([...NO_HOOKS, '-C', root, ...args]), {
    encoding: 'utf8',
    env: scrubbedChildEnv(process.env, { ...HARDENED_GIT_ENV, ...extraEnv }),
    maxBuffer: 16 * 1024 * 1024,
  });
}

/** What a person chose for one conflict. */
export type Choice = { pick: 'ours' } | { pick: 'theirs' } | { pick: 'both' } | { pick: 'manual'; text: string };

export interface ConflictBlock { ours: string[]; base: string[] | null; theirs: string[] }
export type Piece = { text: string[] } | { conflict: ConflictBlock };

/** git's own marker length. A side that holds a longer marker-like line needs a longer one, so no line of a side is a boundary. */
const DEFAULT_SIZE = 7;

/** Whether `raw` is a marker of this character and length. A trailing carriage return (CRLF files) does not count. */
function isMarker(raw: string, char: string, size: number): boolean {
  const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  return line === char.repeat(size) || line.startsWith(`${char.repeat(size)} `);
}

/** The longest run of a marker character that starts a line of the text. */
function longestMarkerRun(text: string): number {
  let longest = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const run = /^(<+|=+|>+|\|+)( |$)/.exec(line);
    if (run) longest = Math.max(longest, run[1]!.length);
  }
  return longest;
}

/**
 * The conflicts of a text, read with markers of `size`. A conflict is its own piece; the lines around it stay exactly as they
 * are (their line endings included). An unclosed marker is kept as plain text.
 */
export function splitConflicts(text: string, size = DEFAULT_SIZE): Piece[] {
  const lines = text.split('\n');
  const pieces: Piece[] = [];
  let plain: string[] = [];
  let block: ConflictBlock | null = null;
  let mode: 'ours' | 'base' | 'theirs' = 'ours';
  let raw: string[] = [];
  for (const line of lines) {
    if (!block) {
      if (isMarker(line, '<', size)) {
        if (plain.length) pieces.push({ text: plain });
        plain = [];
        block = { ours: [], base: null, theirs: [] };
        mode = 'ours';
        raw = [line];
      } else plain.push(line);
      continue;
    }
    raw.push(line);
    if (mode === 'ours' && isMarker(line, '|', size)) { block.base = []; mode = 'base'; continue; }
    if (mode !== 'theirs' && isMarker(line, '=', size)) { mode = 'theirs'; continue; }
    if (mode === 'theirs' && isMarker(line, '>', size)) { pieces.push({ conflict: block }); block = null; raw = []; continue; }
    if (mode === 'ours') block.ours.push(line);
    else if (mode === 'base') block.base!.push(line);
    else block.theirs.push(line);
  }
  if (block) plain.push(...raw);
  if (plain.length) pieces.push({ text: plain });
  return pieces;
}

export function conflictCount(pieces: Piece[]): number {
  return pieces.filter((piece) => 'conflict' in piece).length;
}

const linesOf = (text: string): string[] => (text === '' ? [] : text.split('\n'));

/**
 * The file with the person's choices applied, one per conflict in order. A conflict with no choice yet keeps its markers, and
 * `open` counts them; a file with open conflicts cannot be saved.
 */
export function renderResolved(pieces: Piece[], choices: ReadonlyArray<Choice | undefined>, size = DEFAULT_SIZE): { text: string; open: number } {
  const out: string[] = [];
  let index = 0;
  let open = 0;
  for (const piece of pieces) {
    if ('text' in piece) {
      out.push(...piece.text);
      continue;
    }
    const choice = choices[index++];
    const block = piece.conflict;
    if (!choice) {
      open += 1;
      out.push(`${'<'.repeat(size)} ours`, ...block.ours, `${'='.repeat(size)}`, ...block.theirs, `${'>'.repeat(size)} theirs`);
    } else if (choice.pick === 'ours') out.push(...block.ours);
    else if (choice.pick === 'theirs') out.push(...block.theirs);
    else if (choice.pick === 'both') out.push(...block.ours, ...block.theirs);
    else out.push(...linesOf(choice.text));
  }
  return { text: out.join('\n'), open };
}

export type FileKind = 'text' | 'binary' | 'deleted_ours' | 'deleted_theirs';

/** One side of a conflicted file as git stored it: 1 base, 2 ours, 3 theirs. Null when that side has no such file. */
function stageText(root: string, file: string, stage: number): string | null {
  const shown = spawnSync('git', hardenGitArgs(['-C', root, 'show', `:${stage}:${file}`]), { env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV), maxBuffer: 16 * 1024 * 1024 });
  return shown.status === 0 ? Buffer.from(shown.stdout).toString('utf8') : null;
}

/** git's own three-way merge of the sides with markers of `size`. Used to read the conflicts from the stored sides, not the text. */
function mergeText(ours: string, base: string, theirs: string, size: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-merge-'));
  try {
    writeFileSync(path.join(dir, 'ours'), ours, 'utf8');
    writeFileSync(path.join(dir, 'base'), base, 'utf8');
    writeFileSync(path.join(dir, 'theirs'), theirs, 'utf8');
    const merged = spawnSync('git', hardenGitArgs(['merge-file', '-p', `--marker-size=${size}`, '-L', 'ours', '-L', 'base', '-L', 'theirs', 'ours', 'base', 'theirs']), {
      cwd: dir,
      encoding: 'utf8',
      env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV),
      maxBuffer: 16 * 1024 * 1024,
    });
    return merged.stdout ?? '';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The text with the labels after conflict markers removed, so git's own labels and ours compare equal. */
const withoutLabels = (text: string): string =>
  text.split('\n').map((line) => (/^(<{7}|>{7}|\|{7})( |$)/.test(line) ? line.replace(/^(<{7}|>{7}|\|{7}).*$/, '$1') : line)).join('\n');

/**
 * The pieces the screen shows and a save writes. The conflicts come from git's stored sides, merged again with markers longer
 * than any marker-like line in a side, so an underline or a line about git is never taken for a boundary. A file the person has
 * edited by hand is read from its own markers instead; that is refused when a side holds a marker-like line, which would be
 * ambiguous (`ambiguous`).
 */
export interface Source { pieces: Piece[]; size: number; ambiguous: boolean }
export function sourceOf(root: string, file: string, buffer: Buffer): Source {
  const ours = stageText(root, file, 2);
  const theirs = stageText(root, file, 3);
  const working = buffer.toString('utf8');
  if (ours === null || theirs === null) return { pieces: splitConflicts(working), size: DEFAULT_SIZE, ambiguous: false };
  const base = stageText(root, file, 1) ?? '';
  const size = Math.max(DEFAULT_SIZE, longestMarkerRun([ours, base, theirs].join('\n')) + 1);
  // Labels differ (git writes the branch names), so they are left out of the comparison.
  if (withoutLabels(working) === withoutLabels(mergeText(ours, base, theirs, DEFAULT_SIZE))) {
    return { pieces: splitConflicts(mergeText(ours, base, theirs, size), size), size, ambiguous: false };
  }
  return { pieces: splitConflicts(working), size: DEFAULT_SIZE, ambiguous: size > DEFAULT_SIZE };
}

/**
 * Whether a file that was merged still holds conflict markers the merge did not write: more `<<<<<<<` or `>>>>>>>` lines than
 * either parent has. An underline (a line of `=`) is never counted.
 */
export function leftoverMarkers(root: string, file: string): boolean {
  const count = (text: string, char: string) => text.split('\n').filter((line) => isMarker(line, char, DEFAULT_SIZE)).length;
  const working = workingBuffer(root, file).toString('utf8');
  const parents = ['HEAD', 'MERGE_HEAD']
    .map((rev) => gitIn(root, ['show', `${rev}:${file}`]))
    .filter((shown) => shown.status === 0)
    .map((shown) => shown.stdout ?? '');
  return ['<', '>'].some((char) => count(working, char) > Math.max(0, ...parents.map((text) => count(text, char))));
}

/** A conflicted file as the screen shows it. `hash` is the file on disk now, sent back with a save. */
export interface ConflictFileView {
  path: string;
  kind: FileKind;
  conflicts: number;
  hash: string;
  labels: { ours: string; theirs: string };
  /** The conflicts, both sides each (text files only). Empty when the file is too large to show. */
  blocks: Array<{ ours: string; base: string | null; theirs: string }>;
  /** Too large to show side by side: only the whole-file choices are offered. */
  tooLarge: boolean;
}

/** A file this large is not shown side by side; the whole-file choices still work. */
export const SHOWN_BYTES = 300 * 1024;

export const hashOf = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex');

/** The conflicted files of the folder, straight from git's own record of unmerged entries. */
export function unmergedPaths(root: string): string[] {
  return (gitIn(root, ['diff', '--name-only', '--diff-filter=U']).stdout ?? '').split('\n').filter(Boolean);
}

function stagesOf(root: string, file: string): Set<number> {
  const found = new Set<number>();
  for (const line of (gitIn(root, ['ls-files', '-u', '--', file]).stdout ?? '').split('\n')) {
    const stage = Number(line.split(/\s+/)[2]);
    if (stage) found.add(stage);
  }
  return found;
}

/** Whether either side of the conflict is binary. git writes one side into a binary file with no markers, so the stored sides decide. */
function sidesBinary(root: string, file: string): boolean {
  return [2, 3].some((stage) => {
    const shown = spawnSync('git', hardenGitArgs(['-C', root, 'show', `:${stage}:${file}`]), { env: scrubbedChildEnv(process.env, HARDENED_GIT_ENV), maxBuffer: 16 * 1024 * 1024 });
    return shown.status === 0 && Buffer.from(shown.stdout).includes(0);
  });
}

/** The file's kind: a side that deleted it, a binary file, or text with conflicts in it. */
export function kindOf(root: string, file: string): FileKind {
  const stages = stagesOf(root, file);
  if (!stages.has(2)) return 'deleted_ours';
  if (!stages.has(3)) return 'deleted_theirs';
  return sidesBinary(root, file) ? 'binary' : 'text';
}

function workingBuffer(root: string, file: string): Buffer {
  try {
    return readFileSync(path.join(root, file));
  } catch {
    return Buffer.alloc(0);
  }
}

/** The screen's view of one conflicted file, as it is on disk now. */
export function viewOf(root: string, file: string, labels: { ours: string; theirs: string }): ConflictFileView {
  const buffer = workingBuffer(root, file);
  const kind = kindOf(root, file);
  const tooLarge = buffer.length > SHOWN_BYTES;
  const source = kind === 'text' ? sourceOf(root, file, buffer) : null;
  const pieces = source?.pieces ?? [];
  const blocks = tooLarge ? [] : pieces.flatMap((piece) => ('conflict' in piece ? [{ ours: visible(piece.conflict.ours), base: piece.conflict.base ? visible(piece.conflict.base) : null, theirs: visible(piece.conflict.theirs) }] : []));
  return { path: file, kind, conflicts: conflictCount(pieces), hash: hashOf(buffer), labels, blocks, tooLarge };
}

/** Lines as the screen shows them: without the carriage return of a CRLF file. */
const visible = (lines: string[]): string => lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line)).join('\n');

/** What a save does with a file: the choices for each conflict, a whole-file side, or keep or remove a file one side deleted. */
export type SaveHow =
  | { kind: 'choices'; choices: Array<Choice | undefined> }
  | { kind: 'whole'; side: 'ours' | 'theirs' }
  | { kind: 'deleted'; keep: boolean };

export type SaveOutcome =
  | { ok: true }
  | { ok: false; reason: string; changed?: true; view?: ConflictFileView };

/** The result the file would have, without writing it. Used for the preview. */
export function previewFile(root: string, file: string, choices: Array<Choice | undefined>): { text: string; open: number } {
  const source = sourceOf(root, file, workingBuffer(root, file));
  return renderResolved(source.pieces, choices, source.size);
}

/**
 * Saves one conflicted file's result and marks it resolved, as `git add` does. Refuses a file that is not in conflict, one
 * whose hash differs from the copy the person was shown (it changed on disk: the caller reloads it, nothing is overwritten),
 * and a choice set that still leaves a conflict open.
 */
export function saveFile(root: string, file: string, shownHash: string, how: SaveHow, labels: { ours: string; theirs: string }): SaveOutcome {
  if (!unmergedPaths(root).includes(file)) return { ok: false, reason: `${file} is not in conflict any more.` };
  const buffer = workingBuffer(root, file);
  if (hashOf(buffer) !== shownHash) return { ok: false, changed: true, reason: `${file} changed on disk after you opened it, so it was reloaded. Check it, then choose again. Nothing was overwritten.`, view: viewOf(root, file, labels) };
  const kind = kindOf(root, file);
  if (how.kind === 'choices') {
    if (kind !== 'text') return { ok: false, reason: 'This file has no conflicts to choose between. Use the whole-file choices.' };
    const source = sourceOf(root, file, buffer);
    if (source.ambiguous) return { ok: false, reason: `${file} was edited by hand and a line in its conflict looks like a marker, so it cannot be read safely. Edit it in your editor, or use the whole-file choices.` };
    const { text, open } = renderResolved(source.pieces, how.choices, source.size);
    if (open > 0) return { ok: false, reason: `${open} ${open === 1 ? 'conflict is' : 'conflicts are'} not chosen yet.` };
    writeFileSync(path.join(root, file), text, 'utf8');
    return stage(root, file);
  }
  if (how.kind === 'whole') {
    const checkout = gitIn(root, ['checkout', how.side === 'ours' ? '--ours' : '--theirs', '--', file]);
    if (checkout.status !== 0) return { ok: false, reason: `${file} could not be taken from ${how.side === 'ours' ? 'your side' : 'the other side'}: ${(checkout.stderr || '').split('\n')[0]}` };
    return stage(root, file);
  }
  // A file one side deleted: keep the side that still has it, or remove it.
  if (!how.keep) {
    const removed = gitIn(root, ['rm', '-q', '--', file]);
    return removed.status === 0 ? { ok: true } : { ok: false, reason: `${file} could not be removed: ${(removed.stderr || '').split('\n')[0]}` };
  }
  const side = kind === 'deleted_ours' ? 'theirs' : 'ours';
  const checkout = gitIn(root, ['checkout', side === 'ours' ? '--ours' : '--theirs', '--', file]);
  if (checkout.status !== 0) return { ok: false, reason: `${file} could not be kept: ${(checkout.stderr || '').split('\n')[0]}` };
  return stage(root, file);
}

function stage(root: string, file: string): SaveOutcome {
  const added = gitIn(root, ['add', '--', file]);
  return added.status === 0 ? { ok: true } : { ok: false, reason: `${file} was saved but could not be marked resolved: ${(added.stderr || '').split('\n')[0]}` };
}
