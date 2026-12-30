/**
 * The tidy plan, worked out from a list of files. Pure: no disk access here, so the same rules are tested on thousands of
 * names at once. The caller supplies what the disk knows (which names are taken, which files have the same content).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DUPLICATES_FOLDER, GROUPS, groupOf, type Group } from './classify';

/** A file that is a plain file in the folder, at the top level. */
export interface Scanned {
  name: string;
  /** Full path on disk. */
  path: string;
  size: number;
  mtimeMs: number;
  /** The subfolder it lives in, relative to the folder tidied, when it was found inside one. */
  folder?: string;
}

/** Something left where it is, and why, in the person's words. */
export interface Skipped {
  name: string;
  why: string;
}

export interface PlannedMove {
  /** Name of the file now, inside the folder. */
  from: string;
  /** Where it goes, inside the folder, as `Group/name` or `_Duplicates/name`. */
  to: string;
  group: string;
  size: number;
  mtimeMs: number;
  /** What changed in the name, when it did. */
  renamed?: string;
  /** A whole subfolder moved as one item. Its `digest` must still match when the move runs. */
  isDir?: boolean;
  digest?: string;
  /** Where it goes outside the folder, when that is the Trash. Otherwise `to` is inside the folder. */
  toAbsolute?: string;
  /** For a duplicate: the file kept in its place, relative to the folder, and its content hash when planned. */
  keptAs?: string;
  keptDigest?: string;
}

/** A name that marks a copy: "copy of x", "x copy", "x (1)" or "x 2". */
export function copyMarkOf(name: string): boolean {
  const stem = name.replace(/\.[^./]+$/, '');
  return /^copy of /i.test(stem) || /\scopy( \d+)?$/i.test(stem) || /\s\(\d+\)$/.test(stem) || /\s\d+$/.test(stem);
}

/** A loose subfolder, already looked at. `why` says it stays; otherwise it moves to `group`. */
export interface FolderItem {
  name: string;
  path: string;
  size: number;
  digest: string;
  group?: Group;
  why?: string;
}

export interface PlanGroup {
  name: string;
  count: number;
  examples: string[];
}

export interface Plan {
  id: string;
  root: string;
  createdAt: number;
  moves: PlannedMove[];
  duplicates: PlannedMove[];
  leftAlone: Skipped[];
  groups: PlanGroup[];
  leaveOut: string[];
  /** The short version the person reads before the yes. */
  summary: string;
}

export interface PlanOptions {
  root: string;
  files: Scanned[];
  /** What scanning already left alone (folders, hidden files, links, placeholders). */
  skipped: Skipped[];
  now: number;
  id?: string;
  /** Group names the person asked to leave as they are, such as "Photos". */
  leaveOut?: string[];
  /** Loose subfolders, decided by the caller. */
  folders?: FolderItem[];
  /** Where duplicates go: a folder inside the one tidied (the default), or the Mac's Trash, which is never emptied here. */
  duplicatesTo?: 'folder' | 'trash';
  /** The Trash folder, when duplicates go there. Its names are made unique here so nothing is replaced. */
  trashDir?: string;
  /** Whether a path under the folder is already taken (relative, with `/`). */
  taken?: (relative: string) => boolean;
  /** The content hash of a file, when it was worked out for same-size files. Left out, no duplicates are found. */
  hash?: (file: Scanned) => string | undefined;
}

/** Files changed more recently than this may still be being written, so they wait. */
export const RECENT_MS = 60_000;
/** Longest file name Tic writes, in bytes. Long names are shortened, keeping the extension. */
export const NAME_MAX_BYTES = 200;
const EXAMPLES = 3;
const EXAMPLE_CHARS = 60;

const lower = (value: string) => value.toLowerCase();

/** Shortens a name to fit, by whole characters (emoji included), keeping the extension. */
export function fitName(name: string): { name: string; shortened: boolean } {
  if (Buffer.byteLength(name) <= NAME_MAX_BYTES) return { name, shortened: false };
  const dot = path.extname(name);
  const ext = dot.length > 1 && dot.length <= 12 ? dot : '';
  const stem = ext ? name.slice(0, -ext.length) : name;
  const budget = NAME_MAX_BYTES - Buffer.byteLength(ext);
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let kept = '';
  for (const { segment } of segmenter.segment(stem)) {
    if (Buffer.byteLength(kept + segment) > budget) break;
    kept += segment;
  }
  return { name: kept.trimEnd() + ext, shortened: true };
}

/** A name in the Trash that is not there yet, so a file put there never replaces another. */
function uniqueInTrash(trashDir: string, name: string, reserved: Set<string>): string {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = name;
  let counter = 2;
  const taken = (value: string) => reserved.has(value.toLowerCase()) || existsSync(path.join(trashDir, value));
  while (taken(candidate)) {
    candidate = `${stem} ${counter}${ext}`;
    counter += 1;
  }
  reserved.add(candidate.toLowerCase());
  return candidate;
}

/** A name that does not clash, by adding " (2)", " (3)" before the extension. */
function freeName(folder: string, name: string, taken: (relative: string) => boolean, reserved: Set<string>): { name: string; renamed?: string } {
  const isFree = (candidate: string) => !taken(`${folder}/${candidate}`) && !reserved.has(lower(`${folder}/${candidate}`));
  if (isFree(name)) {
    reserved.add(lower(`${folder}/${name}`));
    return { name };
  }
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let counter = 2;
  let candidate = `${stem} (${counter})${ext}`;
  while (!isFree(candidate)) {
    counter += 1;
    candidate = `${stem} (${counter})${ext}`;
  }
  reserved.add(lower(`${folder}/${candidate}`));
  return { name: candidate, renamed: 'A file of that name already exists, so this one gets a number' };
}

const short = (name: string) => (name.length > EXAMPLE_CHARS ? `${name.slice(0, EXAMPLE_CHARS - 1)}…` : name);

/** Builds the plan. Deterministic for the same inputs: moves are ordered by group, then by name. */
export function buildPlan(options: PlanOptions): Plan {
  const leaveOut = new Set((options.leaveOut ?? []).map(lower));
  const taken = options.taken ?? (() => false);
  const leftAlone: Skipped[] = [...options.skipped];
  const candidates: { file: Scanned; group: Group }[] = [];

  for (const file of options.files) {
    if (options.now - file.mtimeMs < RECENT_MS) {
      leftAlone.push({ name: file.name, why: 'Changed in the last minute, so left for now.' });
      continue;
    }
    const group = groupOf(file.name);
    if (!group) {
      leftAlone.push({ name: file.name, why: 'A kind of file Tic does not sort yet.' });
      continue;
    }
    if (leaveOut.has(lower(group))) {
      leftAlone.push({ name: file.name, why: `Left out at your request (${group}).` });
      continue;
    }
    candidates.push({ file, group });
  }

  // Exact duplicates: same size first (cheap), then same content. The first name in order stays where it is sorted.
  const duplicatePaths = new Map<string, { kept: Scanned; digest: string }>();
  if (options.hash) {
    const bySize = new Map<number, Scanned[]>();
    for (const { file } of candidates) bySize.set(file.size, [...(bySize.get(file.size) ?? []), file]);
    for (const sameSize of bySize.values()) {
      if (sameSize.length < 2) continue;
      const byHash = new Map<string, Scanned[]>();
      for (const file of sameSize) {
        const digest = options.hash(file);
        if (digest) byHash.set(digest, [...(byHash.get(digest) ?? []), file]);
      }
      for (const [digest, same] of byHash.entries()) {
        if (same.length < 2) continue;
        // The kept file has no copy mark, then is the oldest, then comes first by name.
        const ordered = [...same].sort((a, b) => Number(copyMarkOf(a.name)) - Number(copyMarkOf(b.name)) || a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
        const kept = ordered[0]!;
        for (const copy of ordered.slice(1)) duplicatePaths.set(copy.path, { kept, digest });
      }
    }
  }

  const reserved = new Set<string>();
  const trashNames = new Set<string>();
  const moves: PlannedMove[] = [];
  const duplicates: PlannedMove[] = [];
  const ordered = [...candidates].sort((a, b) => (a.group === b.group ? a.file.name.localeCompare(b.file.name) : GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group)));
  for (const { file, group } of ordered) {
    const dup = duplicatePaths.get(file.path);
    const isCopy = dup !== undefined;
    const inside = file.folder ? `${file.folder}/` : '';
    const folder = isCopy ? `${inside}${DUPLICATES_FOLDER}` : `${inside}${group}`;
    const fitted = fitName(file.name);
    const placed = freeName(folder, fitted.name, taken, reserved);
    const reasons = [fitted.shortened ? 'Name shortened to fit' : '', placed.renamed ?? ''].filter(Boolean).join('; ');
    const toTrash = isCopy && options.duplicatesTo === 'trash' && options.trashDir;
    const trashName = toTrash ? uniqueInTrash(options.trashDir!, placed.name, trashNames) : undefined;
    const move: PlannedMove = {
      from: `${inside}${file.name}`,
      to: trashName ? `${trashName}` : `${folder}/${placed.name}`,
      ...(trashName ? { toAbsolute: path.join(options.trashDir!, trashName) } : {}),
      ...(dup ? { keptAs: path.relative(options.root, dup.kept.path), keptDigest: dup.digest } : {}),
      group: isCopy ? 'Duplicates' : group,
      size: file.size,
      mtimeMs: file.mtimeMs,
      ...(reasons ? { renamed: reasons } : {}),
    };
    (isCopy ? duplicates : moves).push(move);
  }

  for (const item of options.folders ?? []) {
    if (item.why || !item.group) {
      leftAlone.push({ name: item.name, why: item.why ?? 'Not sorted, left as it is.' });
      continue;
    }
    if (leaveOut.has(lower(item.group))) {
      leftAlone.push({ name: item.name, why: `Left out at your request (${item.group}).` });
      continue;
    }
    const placed = freeName(item.group, item.name, taken, reserved);
    moves.push({
      from: item.name,
      to: `${item.group}/${placed.name}`,
      group: item.group,
      size: item.size,
      mtimeMs: 0,
      isDir: true,
      digest: item.digest,
      ...(placed.renamed ? { renamed: placed.renamed } : {}),
    });
  }

  const groups: PlanGroup[] = GROUPS.map((name) => {
    const inGroup = moves.filter((move) => move.group === name).map((move) => move.from);
    return { name, count: inGroup.length, examples: inGroup.slice(0, EXAMPLES).map(short) };
  }).filter((group) => group.count > 0);
  if (duplicates.length) groups.push({ name: 'Duplicates', count: duplicates.length, examples: duplicates.slice(0, EXAMPLES).map((move) => short(move.from)) });

  const renamed = [...moves, ...duplicates].filter((move) => move.renamed).length;
  // A list in Markdown, with a blank line before it, so each group reads on its own line in the chat.
  const leftLines = leftAlone.slice(0, 5).map((item) => `- "${short(item.name)}": ${item.why}`);
  // Only the counts that are not zero are said.
  const counts = [
    `${moves.length} to move`,
    ...(duplicates.length ? [`${duplicates.length} duplicates to ${options.duplicatesTo === 'trash' ? 'the Trash' : DUPLICATES_FOLDER}`] : []),
    ...(renamed ? [`${renamed} renamed`] : []),
    ...(leftAlone.length ? [`${leftAlone.length} left alone`] : []),
  ];
  const summary = [
    `Plan for ${path.basename(options.root)}: ${counts.join(', ')}.`,
    '',
    ...groups.map((group) => `- ${group.name}: ${group.count} (e.g. ${group.examples.map((name) => `"${name}"`).join(', ')})`),
    ...(leftAlone.length ? ['', `Left alone: ${leftAlone.length}`, ...leftLines] : []),
  ].join('\n');

  return {
    id: options.id ?? '',
    root: options.root,
    createdAt: options.now,
    moves,
    duplicates,
    leftAlone,
    groups,
    leaveOut: [...(options.leaveOut ?? [])],
    summary,
  };
}

/** Every line of the plan, for the person to read before the yes. Capped so a huge plan stays readable. */
export function planDetail(plan: Plan, max = 60): string {
  const lines = [plan.summary, ''];
  const all = [...plan.moves, ...plan.duplicates];
  const room = Math.max(0, max - lines.length);
  for (const move of all.slice(0, room)) lines.push(`${move.from} → ${move.to}${move.renamed ? ` (${move.renamed})` : ''}`);
  if (all.length > room) lines.push(`… and ${all.length - room} more`);
  return lines.join('\n');
}
