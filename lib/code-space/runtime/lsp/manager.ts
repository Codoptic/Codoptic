import { spawn } from 'node:child_process';
import path from 'node:path';
import { LspClient } from './client';
import { ensureLanguageServers, readInstalled } from './install';
import { lspEnabled, lspInstallEnabled, resolveLaunch, specForFile, type LspServerSpec } from './servers';

/**
 * One language server per (project, language), started the first time a file of that language is edited or
 * asked about, stopped after ten idle minutes and when Codoptic exits.
 *
 * A server that fails to start is not retried for five minutes. A server missing from PATH and from Codoptic's own
 * folder is installed in the background (pinned, no install scripts); the edit that asked does not wait for it.
 */
const IDLE_MS = 10 * 60_000;
const RETRY_AFTER_MS = 5 * 60_000;
const MAX_SERVERS = 4;
const START_TIMEOUT_MS = 15_000;
// A server that started and then died is tried again after 5 s, 10 s, 20 s and so on up to the retry limit above, and the count
// starts over once a server has stayed up for a minute (QA LSP-2).
const CRASH_BACKOFF_MS = 5_000;
const STABLE_MS = 60_000;
/** After this many crashes in a row the server is left off until Codoptic restarts: a server that always dies is not worth a 15 s wait (QA2-8). */
const MAX_CRASHES = 5;

export type ServerState =
  | { status: 'ready'; client: LspClient; spec: LspServerSpec }
  | { status: 'installing'; spec: LspServerSpec }
  | { status: 'unavailable'; spec: LspServerSpec; reason: string }
  | { status: 'off' };

interface Entry {
  client: LspClient;
  idle: NodeJS.Timeout;
  startedAt: number;
}

const running = new Map<string, Entry>();
const starting = new Map<string, Promise<LspClient | null>>();
/** Start failures per server and project: when the last one was and how many in a row (QA pass 3 X3). A start that works clears it. */
const failedAt = new Map<string, { at: number; count: number }>();
/** Failed starts in a row after which a server is not tried again until Codoptic restarts. */
const MAX_START_FAILURES = 3;
const crashes = new Map<string, { count: number; at: number }>();
const announcements: string[] = [];
let installing = false;
let installAttempted = false;
let exitHookInstalled = false;

function keyOf(root: string, spec: LspServerSpec): string {
  return `${path.resolve(root)}\u0000${spec.id}`;
}

function touch(key: string, entry: Entry): void {
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => void stopKey(key), IDLE_MS);
  entry.idle.unref?.();
}

async function stopKey(key: string): Promise<void> {
  const entry = running.get(key);
  if (!entry) return;
  running.delete(key);
  clearTimeout(entry.idle);
  await entry.client.close();
}

const EXIT_KILL_GRACE_MS = 2_000;

/**
 * Ask each process group to stop, and make sure it does: SIGTERM now, and SIGKILL after a grace period from a detached
 * helper, because nothing async runs once the process is exiting and a server stuck in a long analysis can ignore SIGTERM
 * and outlive Codoptic (QA2 LSP-4). The helper only signals the group it was given.
 */
export function stopGroupsWithGrace(pids: number[], graceMs: number = EXIT_KILL_GRACE_MS): void {
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 1) continue;
    try {
      process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  const group = pids.filter((pid) => Number.isInteger(pid) && pid > 1);
  if (!group.length || process.platform === 'win32') return;
  try {
    const targets = group.map((pid) => `-${pid}`).join(' ');
    // `-s KILL`: dash, which is /bin/sh on Ubuntu, reads `kill -KILL -- -pid` as an illegal number and kills nothing.
    const helper = spawn('/bin/sh', ['-c', `sleep ${Math.max(0.05, graceMs / 1000)}; kill -s KILL -- ${targets} 2>/dev/null; exit 0`], { detached: true, stdio: 'ignore' });
    helper.unref();
  } catch {
    // The helper could not start; SIGTERM was still sent.
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    const pids: number[] = [];
    for (const entry of running.values()) {
      const pid = entry.client.pid;
      // A dead server's pid may belong to another process by now.
      if (pid && entry.client.isAlive()) pids.push(pid);
    }
    stopGroupsWithGrace(pids);
  });
}

async function startServer(root: string, spec: LspServerSpec, key: string): Promise<LspClient | null> {
  const launch = await resolveLaunch(spec);
  if (!launch) return null;
  try {
    for (const [name, entry] of running) {
      if (!entry.client.isAlive()) {
        clearTimeout(entry.idle);
        running.delete(name);
      }
    }
    if (running.size >= MAX_SERVERS) {
      const oldest = running.keys().next().value;
      if (oldest) await stopKey(oldest);
    }
    const client = await LspClient.start({ command: launch.command, args: launch.args, cwd: root, initTimeoutMs: START_TIMEOUT_MS, initializationOptions: launch.initializationOptions, env: launch.env });
    const entry: Entry = { client, idle: setTimeout(() => undefined, 0), startedAt: Date.now() };
    touch(key, entry);
    running.set(key, entry);
    failedAt.delete(key);
    installExitHook();
    return client;
  } catch {
    failedAt.set(key, { at: Date.now(), count: (failedAt.get(key)?.count ?? 0) + 1 });
    return null;
  }
}

function beginInstall(): void {
  if (installing || installAttempted) return;
  installing = true;
  installAttempted = true;
  void ensureLanguageServers()
    .then(async (result) => {
      announcements.push(result.message);
      if (result.ok) {
        // A server that failed before the install may work now.
        failedAt.clear();
        void readInstalled();
      }
    })
    .finally(() => {
      installing = false;
    });
}

/** The server for a file, started if it can be. Never throws, never waits on an install. */
export async function serverFor(root: string, file: string): Promise<ServerState> {
  if (!lspEnabled()) return { status: 'off' };
  const spec = specForFile(file);
  if (!spec) return { status: 'off' };
  const key = keyOf(root, spec);
  const live = running.get(key);
  if (live?.client.isAlive()) {
    touch(key, live);
    return { status: 'ready', client: live.client, spec };
  }
  if (live) {
    // It died after it started: remember, so the next edits do not each wait on a fresh start that crashes the same way.
    running.delete(key);
    clearTimeout(live.idle);
    const before = crashes.get(key);
    const stable = Date.now() - live.startedAt >= STABLE_MS;
    crashes.set(key, { count: stable || !before ? 1 : before.count + 1, at: Date.now() });
  }
  const crashed = crashes.get(key);
  if (crashed && crashed.count >= MAX_CRASHES) {
    return { status: 'unavailable', spec, reason: `the server crashed ${crashed.count} times in a row, so it is turned off for this project until Codoptic restarts` };
  }
  if (crashed && Date.now() - crashed.at < Math.min(RETRY_AFTER_MS, CRASH_BACKOFF_MS * 2 ** (crashed.count - 1))) {
    return { status: 'unavailable', spec, reason: 'the server crashed recently and will be tried again shortly' };
  }
  if (installing && !(await resolveLaunch(spec))) return { status: 'installing', spec };
  const failed = failedAt.get(key);
  if (failed && failed.count >= MAX_START_FAILURES) {
    return { status: 'unavailable', spec, reason: `the server failed to start ${failed.count} times in a row, so it is turned off for this project until Codoptic restarts` };
  }
  if (failed && Date.now() - failed.at < RETRY_AFTER_MS) return { status: 'unavailable', spec, reason: 'the server failed to start recently' };
  let pending = starting.get(key);
  if (!pending) {
    pending = startServer(root, spec, key).finally(() => starting.delete(key));
    starting.set(key, pending);
  }
  const client = await pending;
  if (client) return { status: 'ready', client, spec };
  if (spec.npmBin && lspInstallEnabled() && !installAttempted) {
    beginInstall();
    return { status: 'installing', spec };
  }
  if (installing) return { status: 'installing', spec };
  return { status: 'unavailable', spec, reason: spec.npmBin ? 'it is not installed and installing is off or failed' : `${spec.command} is not on PATH` };
}

/** Messages the person should see once: what was installed, or that an install failed. */
export function takeLspAnnouncements(): string[] {
  return announcements.splice(0);
}

export async function stopAllLspServers(): Promise<void> {
  await Promise.all([...running.keys()].map((key) => stopKey(key)));
  failedAt.clear();
  crashes.clear();
  announcements.length = 0;
  installAttempted = false;
}
