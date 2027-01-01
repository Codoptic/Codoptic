import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { stateFolder } from '@/lib/plugins/files';

/**
 * Who keeps each kept card file (its page or its answer). A file belongs to every run that kept it; a file is removed when no run
 * of any conversation refers to it any more. A conversation that is removed with its history takes its runs' files with it, and
 * so does a run whose record is pruned by retention. Server only. The index is one small file per conversation, named by a digest.
 */
export type KeptRef = { kind: 'html' | 'results'; id: string };
type Index = { version: 1; runs: Record<string, KeptRef[]> };

export const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

const ownersFolder = (): string => path.join(stateFolder(), 'mcp-apps', 'owners');
const indexFile = (sessionId: string): string => path.join(ownersFolder(), `${digestOf(sessionId)}.json`);
const kindFolder = (kind: KeptRef['kind']): string => path.join(stateFolder(), 'mcp-apps', kind);
const fileOf = (ref: KeptRef): string => path.join(kindFolder(ref.kind), `${ref.id}${ref.kind === 'html' ? '.html' : '.json'}`);

async function readIndex(sessionId: string): Promise<Index> {
  try {
    const parsed = JSON.parse(await fs.readFile(indexFile(sessionId), 'utf8')) as Index;
    return parsed && parsed.version === 1 && parsed.runs ? parsed : { version: 1, runs: {} };
  } catch {
    return { version: 1, runs: {} };
  }
}

async function writeIndex(sessionId: string, index: Index): Promise<void> {
  await fs.mkdir(ownersFolder(), { recursive: true, mode: 0o700 });
  const file = indexFile(sessionId);
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temp, JSON.stringify(index), { mode: 0o600 });
  await fs.rename(temp, file);
}

/** Changes to the record run one after the other, so two cards kept at the same moment never drop each other's line. */
let chain: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => undefined);
  return next;
}

/** Records that a run of a conversation keeps these files. */
export function recordKeptCard(sessionId: string, runId: string, refs: KeptRef[]): Promise<void> {
  return refs.length === 0 ? Promise.resolve() : inTurn(() => recordNow(sessionId, runId, refs));
}

async function recordNow(sessionId: string, runId: string, refs: KeptRef[]): Promise<void> {
  const index = await readIndex(sessionId);
  const key = digestOf(runId);
  const merged = new Map([...(index.runs[key] ?? []), ...refs].map((ref) => [`${ref.kind}:${ref.id}`, ref]));
  index.runs[key] = [...merged.values()];
  await writeIndex(sessionId, index);
}

/** Every file some run still refers to, across all conversations. */
async function referencedFiles(): Promise<Set<string>> {
  const used = new Set<string>();
  const names = await fs.readdir(ownersFolder()).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const parsed = await fs.readFile(path.join(ownersFolder(), name), 'utf8').then((text) => JSON.parse(text) as Index).catch(() => null);
    for (const refs of Object.values(parsed?.runs ?? {})) for (const ref of refs) used.add(fileOf(ref));
  }
  return used;
}

/** Removes the files that no run refers to any more, from the refs that were just let go. */
async function dropUnused(refs: KeptRef[]): Promise<void> {
  if (refs.length === 0) return;
  const used = await referencedFiles();
  for (const ref of refs) {
    const file = fileOf(ref);
    if (used.has(file)) continue;
    await fs.rm(file, { force: true }).catch(() => undefined);
    // A kept page's declared addresses go with it (store.ts).
    if (ref.kind === 'html') await fs.rm(path.join(kindFolder('html'), `${ref.id}.network.json`), { force: true }).catch(() => undefined);
  }
}

/**
 * Lets go the files of a conversation's runs: all of them when `runDigests` is omitted (the conversation is removed), else only the
 * runs named by their digest (a record pruned by retention). A file another run still refers to stays.
 */
export function forgetKeptCards(sessionId: string, runDigests?: readonly string[]): Promise<void> {
  return inTurn(() => forgetNow(sessionId, runDigests));
}

async function forgetNow(sessionId: string, runDigests?: readonly string[]): Promise<void> {
  const index = await readIndex(sessionId);
  const gone = runDigests ? Object.keys(index.runs).filter((key) => runDigests.includes(key)) : Object.keys(index.runs);
  if (gone.length === 0 && !runDigests) await fs.rm(indexFile(sessionId), { force: true }).catch(() => undefined);
  if (gone.length === 0) return;
  const refs = gone.flatMap((key) => index.runs[key] ?? []);
  for (const key of gone) delete index.runs[key];
  if (Object.keys(index.runs).length === 0) await fs.rm(indexFile(sessionId), { force: true }).catch(() => undefined);
  else await writeIndex(sessionId, index);
  await dropUnused(refs);
}
