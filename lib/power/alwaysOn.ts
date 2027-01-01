import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { listRoutines } from '@/lib/tic/routines';
import { listTics } from '@/lib/tic/store';
import { awakeMode, keepAwake, type AwakeMode } from './keepAwake';
import { launchPath, loginAgentFile, loginStartLabel, pathToKeep, renderLauncher, renderLoginAgent } from './loginStart';

/**
 * Tic always on: Codoptic starts at login, and this Mac stays awake while a Tic job runs or is due within ten minutes.
 * Off until the person turns it on in Settings. Closing a laptop's lid still sleeps the Mac; nothing here can stop that.
 */
export const DUE_WINDOW_MS = 10 * 60_000;
/** A job that fell due this long ago is claimed by the scheduler already, or is held on purpose (quiet hours): not a reason to stay awake. */
const LATE_GRACE_MS = 2 * 60_000;
const LOOK_EVERY_MS = 30_000;
/** A change needs two looks in a row, so one busy moment never switches the hold on or off. */
const LOOKS_TO_CHANGE = 2;
const DEFAULT_PORT = 3000;

export interface AlwaysOnSettings { on: boolean; port: number; root: string; node: string; label: string; /** The PATH the app ran with when it was turned on, for the login start. */ path: string }
export interface AlwaysOnView { supported: boolean; on: boolean; port: number; holding: boolean; warnings: string[] }
export class AlwaysOnError extends Error {}

const stateRoot = () => process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
/** A test with its own state folder writes its login agent there, so the person's own Library is never touched. */
const agentHome = () => (process.env.CODOPTIC_STATE_DIR ? path.join(stateRoot(), 'always-on', 'home') : os.homedir());
const appRoot = () => process.env.CODOPTIC_APP_ROOT || process.cwd();
const currentLabel = () => loginStartLabel(appRoot());
const folder = () => path.join(stateRoot(), 'always-on');
const settingsFile = (label: string) => path.join(folder(), `${label}.json`);
const scriptFile = (label: string) => path.join(folder(), `${label}.sh`);
const logFile = (label: string) => path.join(folder(), `${label}.log`);

export function readAlwaysOnSettings(label = currentLabel()): AlwaysOnSettings | null {
  try {
    const raw = JSON.parse(readFileSync(settingsFile(label), 'utf8')) as Partial<AlwaysOnSettings>;
    if (raw.on !== true || typeof raw.root !== 'string' || typeof raw.node !== 'string') return null;
    const port = Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) < 65536 ? (raw.port as number) : DEFAULT_PORT;
    const savedPath = typeof raw.path === 'string' && raw.path ? raw.path : launchPath(undefined, path.dirname(raw.node));
    return { on: true, port, root: raw.root, node: raw.node, label, path: savedPath };
  } catch {
    return null;
  }
}

/** Built here means `next start` can run: the build marker and the next binary are both there. */
export const isBuilt = (root: string): boolean => existsSync(path.join(root, '.next', 'BUILD_ID')) && existsSync(path.join(root, 'scripts', 'local-server.mjs'));

function writeLoginStart(settings: AlwaysOnSettings): void {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  writeFileSync(scriptFile(settings.label), renderLauncher({ root: settings.root, node: settings.node, port: settings.port, log: logFile(settings.label), path: settings.path }), { mode: 0o700 });
  chmodSync(scriptFile(settings.label), 0o700);
  const file = loginAgentFile(agentHome(), settings.label);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, renderLoginAgent({ label: settings.label, script: scriptFile(settings.label) }), { mode: 0o600 });
}

/** Removes the login agent, its launcher, its settings and its log. The app that is already running is left alone. */
function removeLoginStart(label: string): void {
  rmSync(loginAgentFile(agentHome(), label), { force: true });
  for (const file of [scriptFile(label), logFile(label), settingsFile(label)]) rmSync(file, { force: true });
}

/** The wake hold: one decision per look, with the real store and Keep awake passed in. Tests pass a pretend clock. */
export interface DueDeps {
  now(): number;
  /** Next due times of the enabled Tic routines. */
  dueAt(): Promise<number[]>;
  /** Routine passes and runs still in progress. */
  working(): number;
  /** Holds the Mac awake; returns the function that lets go. */
  hold(): () => void;
  mode(): AwakeMode;
}

export interface DueHold {
  tick(): Promise<void>;
  holding(): boolean;
  stop(): void;
}

export function createDueHold(deps: DueDeps): DueHold {
  let release: (() => void) | null = null;
  let looks = 0;
  let stopped = false;
  const letGo = () => {
    release?.();
    release = null;
  };
  return {
    async tick() {
      if (stopped) return;
      let want = false;
      let failed = false;
      try {
        const now = deps.now();
        const soon = (await deps.dueAt()).some((at) => at >= now - LATE_GRACE_MS && at <= now + DUE_WINDOW_MS);
        want = (soon || deps.working() > 0) && deps.mode() !== 'off';
      } catch {
        failed = true;
      }
      if (failed) {
        looks = 0;
        return letGo();
      }
      if (want === (release !== null)) {
        looks = 0;
        return;
      }
      looks += 1;
      if (looks < LOOKS_TO_CHANGE) return;
      looks = 0;
      if (want) release = deps.hold();
      else letGo();
    },
    holding: () => release !== null,
    stop() {
      stopped = true;
      letGo();
    },
  };
}

/** The routine scheduler's own count of passes and runs in progress. Read only: the scheduler owns it. */
const schedulerSlot = () => processShared<{ current: { work: Set<unknown>; stopped: boolean } | null }>('tic.routines.scheduler', () => ({ current: null }));

/** Tic routine passes and runs, plus Code Space background jobs that have not finished. Read only: their owners keep them. */
export function workingNow(): number {
  const current = schedulerSlot().current;
  const routines = current && !current.stopped ? current.work.size : 0;
  const jobs = processShared<Map<string, { done: boolean }>>('backgroundJobs.jobs', () => new Map());
  let running = 0;
  for (const job of jobs.values()) if (!job.done) running += 1;
  return routines + running;
}

const realDeps = (): DueDeps => ({
  now: () => Date.now(),
  dueAt: async () => {
    const due: number[] = [];
    for (const tic of await listTics()) {
      for (const routine of await listRoutines(tic.id)) if (routine.enabled && routine.nextAt !== null) due.push(routine.nextAt);
    }
    return due;
  },
  working: workingNow,
  hold: () => keepAwake('tic-due'),
  mode: awakeMode,
});

const hold = processShared<{ current: DueHold | null; timer: ReturnType<typeof setInterval> | null }>('alwaysOn.hold', () => ({ current: null, timer: null }));

function startDueHold(): void {
  if (hold.current) return;
  const current = createDueHold(realDeps());
  hold.current = current;
  hold.timer = setInterval(() => void current.tick(), LOOK_EVERY_MS);
  hold.timer.unref?.();
}

function stopDueHold(): void {
  if (hold.timer) clearInterval(hold.timer);
  hold.timer = null;
  hold.current?.stop();
  hold.current = null;
}

export function alwaysOnView(): AlwaysOnView {
  const settings = readAlwaysOnSettings();
  const supported = process.platform === 'darwin';
  const warnings: string[] = [];
  if (settings) {
    if (!existsSync(settings.root)) warnings.push('Codoptic\u2019s folder has moved. Start Codoptic from its new place, then turn this on there.');
    else if (!existsSync(settings.node)) warnings.push('Node has moved. It is refreshed the next time Codoptic starts.');
    if (awakeMode() === 'off') warnings.push('Keep awake is set to Off, so this Mac is not kept awake for Tic jobs.');
  }
  return { supported, on: settings !== null, port: settings?.port ?? DEFAULT_PORT, holding: hold.current?.holding() ?? false, warnings };
}

/** Turns Tic always on or off for this copy. Turning it on needs a built app; turning it off removes every file it wrote. */
export async function setAlwaysOn(on: boolean, port: number): Promise<AlwaysOnView> {
  if (process.platform !== 'darwin') throw new AlwaysOnError('Tic always on works on a Mac only.');
  const label = currentLabel();
  if (!on) {
    removeLoginStart(label);
    stopDueHold();
    return alwaysOnView();
  }
  const root = appRoot();
  if (!isBuilt(root)) throw new AlwaysOnError('Build Codoptic once first (npm run build), then turn this on.');
  const settings: AlwaysOnSettings = { on: true, port, root, node: process.execPath, label, path: launchPath(process.env.PATH, path.dirname(process.execPath)) };
  try {
    writeLoginStart(settings);
  } catch {
    removeLoginStart(label);
    throw new AlwaysOnError('The login start could not be saved. Check that this Mac lets Codoptic write to its Library folder.');
  }
  writeFileSync(settingsFile(label), JSON.stringify(settings), { mode: 0o600 });
  startDueHold();
  return alwaysOnView();
}

/** Called once at start: refreshes the login start with this running node and folder, and resumes the hold if it is on. */
export function resumeAlwaysOnAtBoot(): void {
  if (process.platform !== 'darwin') return;
  const settings = readAlwaysOnSettings();
  if (!settings) return;
  try {
    if (isBuilt(appRoot())) {
      const nodeDir = path.dirname(process.execPath);
      const fresh = launchPath(process.env.PATH, nodeDir);
      const refreshed: AlwaysOnSettings = { ...settings, root: appRoot(), node: process.execPath, path: pathToKeep(settings.path, fresh, nodeDir) };
      writeLoginStart(refreshed);
      writeFileSync(settingsFile(refreshed.label), JSON.stringify(refreshed), { mode: 0o600 });
    }
    startDueHold();
  } catch (error) {
    console.error('[always on] the login start was not refreshed', error instanceof Error ? error.message : error);
  }
}
