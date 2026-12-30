/**
 * Starts this Mac's model when Tic needs it for private data, and stops it again once idle: a 35B model holds about
 * 20 GB of memory. Only a model app already installed here is started, never a command taken from a request.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { answers, childEnvironment } from '@/lib/agent/freerouter/localServer';

export const LOCAL_PORT = 8097;
const IDLE_MS = 20 * 60_000;
const START_LIMIT_MS = 5 * 60_000;

export interface LocalServer { binary: string; profile: string }

/** Strata and the newest of its saved setups whose model files are all still there. */
export function findLocalServer(home = os.homedir()): LocalServer | null {
  const binary = ['/Applications', path.join(home, 'Applications'), path.join(home, 'models', 'strata')]
    .map((folder) => path.join(folder, 'Strata.app', 'Contents', 'Resources', 'control', 'bin', 'strata'))
    .find((file) => existsSync(file));
  if (!binary) return null;
  const folder = path.join(home, '.local', 'share', 'strata', 'install');
  let names: string[];
  try { names = readdirSync(folder).filter((name) => /^strata-.+\.json$/.test(name)); } catch { return null; }
  const usable = names.map((name) => path.join(folder, name)).filter((file) => {
    try {
      const config = JSON.parse(readFileSync(file, 'utf8')) as { tokenizer?: string; args?: string[] };
      return [config.tokenizer, ...(config.args ?? []).filter((value) => value.startsWith('/'))].every((needed) => !needed || existsSync(needed));
    } catch {
      return false;
    }
  }).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return usable[0] ? { binary, profile: usable[0] } : null;
}

interface Kept { child: ChildProcess | null; idle: NodeJS.Timeout | null; starting: Promise<boolean> | null; hooked: boolean }
const kept: Kept = ((globalThis as { __codopticTicModel?: Kept }).__codopticTicModel ??= { child: null, idle: null, starting: null, hooked: false });

export function stopLocalModel(): void {
  if (kept.idle) clearTimeout(kept.idle);
  kept.idle = null;
  const child = kept.child;
  kept.child = null;
  child?.kill('SIGTERM');
}

/** Called at each use, so the model stays while Tic is working with it. */
function touch(): void {
  if (!kept.child) return;
  if (kept.idle) clearTimeout(kept.idle);
  kept.idle = setTimeout(stopLocalModel, IDLE_MS);
  kept.idle.unref();
}

async function start(server: LocalServer): Promise<boolean> {
  const logs = process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  const log = openSync(path.join(logs, 'tic-model.log'), 'w', 0o600);
  const child = spawn(server.binary, ['serve', '--profile', server.profile, '--port', String(LOCAL_PORT)], { env: childEnvironment(), stdio: ['ignore', log, log] });
  closeSync(log);
  kept.child = child;
  let ended = false;
  const over = () => {
    ended = true;
    if (kept.child === child) kept.child = null;
  };
  child.once('error', over);
  child.once('exit', over);
  if (!kept.hooked) {
    kept.hooked = true;
    process.once('exit', stopLocalModel);
  }
  const until = Date.now() + START_LIMIT_MS;
  while (!ended && Date.now() < until) {
    if (await answers('127.0.0.1', LOCAL_PORT)) return true;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  if (!ended) stopLocalModel();
  return false;
}

/** True when a model answers on Tic's port, starting one if it must. `onStart` is told when the person will have to wait for that. */
export async function ensureLocalModel(find: () => LocalServer | null = findLocalServer, onStart?: () => void): Promise<boolean> {
  touch();
  if (await answers('127.0.0.1', LOCAL_PORT)) return true;
  if (process.env.CODOPTIC_TIC_NO_LOCAL_START === '1') return false;
  const server = find();
  if (!server) return false;
  onStart?.();
  kept.starting ??= start(server).finally(() => { kept.starting = null; });
  const up = await kept.starting;
  touch();
  return up;
}
