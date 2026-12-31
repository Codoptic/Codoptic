import path from 'node:path';
import { isRecordOf, readJsonFile, stateFolder, updateJsonFile } from './files';
import type { AppState, ToolKind } from './types';

/**
 * The last known state of each app, from its last check, in plugins-state.json. The Plugins page reads this file and never starts a
 * program or waits for the network. A tool is kept with its kind and its pins, so a permission can be answered without a new listing.
 */
export interface CachedTool {
  name: string;
  description: string;
  kind: ToolKind;
  /** The pin of the tool as the last listing saw it (description, schema and hints). */
  pin: string;
  /** The pin before hints were part of it: a stored pin of this form still matches (manager.ts legacyPinOf). */
  legacyPin: string;
}

export interface CachedApp {
  state: AppState;
  says?: string;
  checkedAt?: number;
  tools: CachedTool[];
  /** Tools the server offered that were not kept (too many, or refused by the listing's own rules). */
  rejected: number;
}

export interface StateFile {
  version: 1;
  apps: Record<string, CachedApp>;
}

export const MAX_CACHED_TOOLS = 200;
const STATES: readonly AppState[] = ['connecting', 'on', 'expired', 'failed', 'off'];
const KINDS: readonly ToolKind[] = ['read', 'write', 'delete'];

export const stateFile = (dir: string = stateFolder()): string => path.join(dir, 'plugins-state.json');
const emptyState = (): StateFile => ({ version: 1, apps: {} });
const isState = (value: unknown): value is StateFile => isRecordOf(value, 1);

/** Reads the cache, dropping any entry that is not as written. A bad entry reads as failed, never as on. */
export async function readState(file: string = stateFile()): Promise<StateFile> {
  const raw = await readJsonFile(file, emptyState, isState);
  const apps: Record<string, CachedApp> = {};
  for (const [id, value] of Object.entries(raw.apps)) apps[id] = cleanApp(value);
  return { version: 1, apps };
}

function cleanApp(value: unknown): CachedApp {
  const app = (value ?? {}) as Partial<CachedApp>;
  const tools = Array.isArray(app.tools)
    ? app.tools.filter((tool): tool is CachedTool => Boolean(tool) && typeof tool.name === 'string' && typeof tool.pin === 'string' && KINDS.includes(tool.kind)).slice(0, MAX_CACHED_TOOLS)
    : [];
  return {
    state: STATES.includes(app.state as AppState) ? (app.state as AppState) : 'failed',
    ...(typeof app.says === 'string' ? { says: app.says } : {}),
    ...(typeof app.checkedAt === 'number' ? { checkedAt: app.checkedAt } : {}),
    tools: tools.map((tool) => ({ ...tool, description: String(tool.description ?? '').slice(0, 400), legacyPin: String(tool.legacyPin ?? tool.pin) })),
    rejected: typeof app.rejected === 'number' ? app.rejected : 0,
  };
}

export function updateState(change: (store: StateFile) => void, file: string = stateFile()): Promise<StateFile> {
  return updateJsonFile(file, emptyState, isState, change);
}
