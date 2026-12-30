/**
 * Set up on this Mac for Z-Image Turbo, through mflux. The person reads the plan first: the download size from Hugging Face,
 * the free space, the licences and the Python needed. One yes runs it, Stop ends the step that is running, and a later yes carries
 * on past the steps that finished.
 *
 * Sources: mflux is pinned to 0.25.0 (PyPI), MIT, Python 3.11 or newer (both checked on PyPI today). The model is
 * Tongyi-MAI/Z-Image-Turbo, Apache-2.0 (Hugging Face API, checked today). mflux loads the full repository and quantises at load
 * (`quantize=8`, documented in mflux's README), so quantisation saves memory, not download size.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { defaultRunnerDeps, LocalRunner, RUNNER_SCRIPT } from './localRunner';
import { mediaRoot } from './store';

/** Stands in for a local address when this Mac's own set up is ready: the runner asks for the live address when a picture is made. */
export const MANAGED_LOCAL = 'managed-on-this-mac';

/** The address the picture code should use for the local model: the managed one when set up, else the one the person typed. */
export function localEndpointFor(settings: { localEndpoint?: string }): string {
  return isLocalSetUp() ? MANAGED_LOCAL : settings.localEndpoint ?? '';
}

let runnerInstance: LocalRunner | null = null;
/** The one runner of this app. Built on first use from the venv set up made. */
export function localRunner(): LocalRunner {
  runnerInstance ??= new LocalRunner(defaultRunnerDeps(pythonOf(venvOf()), RUNNER_SCRIPT()));
  return runnerInstance;
}

export const MFLUX_VERSION = '0.25.0';
export const ZIMAGE_TURBO = {
  id: 'local/z-image-turbo',
  label: 'Z-Image Turbo on this Mac',
  repo: 'Tongyi-MAI/Z-Image-Turbo',
  licence: 'Apache-2.0',
  runtime: `mflux ${MFLUX_VERSION}`,
  runtimeLicence: 'MIT',
} as const;

/** Room kept free beyond the download itself, for the model cache and the pictures. */
const SPARE_BYTES = 2 * 1024 ** 3;
const GB = 1024 ** 3;

export type LocalStepId = 'venv' | 'pip' | 'install' | 'weights';
export interface LocalStep { id: LocalStepId; label: string; argv: string[] }
export interface LocalPlan { venv: string; steps: LocalStep[] }
export type Runner = (argv: string[], onLine: (line: string) => void, signal: AbortSignal) => Promise<number>;
export type PythonInfo = { command: string; version: string };

const FAILURE: Record<LocalStepId, string> = {
  venv: 'The Python environment could not be made. Check that Python 3.11 or newer is installed, then try again.',
  pip: 'pip could not be updated. Check the internet connection, then try again.',
  install: 'mflux could not be installed. Check the internet connection, then try again.',
  weights: 'The Z-Image Turbo model could not be downloaded. Check the internet connection and the free disk space, then try again.',
};
const STOPPED = 'Set up was stopped. Press Yes to carry on from the step that was not finished.';

const venvOf = (): string => path.join(mediaRoot(), 'local-runner', 'venv');
const pythonOf = (venv: string): string => path.join(venv, 'bin', 'python');
const readyFile = (): string => path.join(mediaRoot(), 'local-runner', 'ready.json');

export function buildLocalPlan(input: { python: { command: string } }): LocalPlan {
  const venv = venvOf();
  const py = pythonOf(venv);
  return {
    venv,
    steps: [
      { id: 'venv', label: `Make a Python environment in ${venv}`, argv: [input.python.command, '-m', 'venv', venv] },
      { id: 'pip', label: 'Update pip inside that environment', argv: [py, '-m', 'pip', 'install', '--upgrade', 'pip'] },
      { id: 'install', label: `Install mflux ${MFLUX_VERSION} (MIT licence) from PyPI`, argv: [py, '-m', 'pip', 'install', `mflux==${MFLUX_VERSION}`] },
      {
        id: 'weights',
        label: `Download ${ZIMAGE_TURBO.repo} (Apache-2.0) from Hugging Face`,
        argv: [py, '-c', `from huggingface_hub import snapshot_download; snapshot_download('${ZIMAGE_TURBO.repo}')`],
      },
    ],
  };
}

/** The download size: the files of the repository, read from Hugging Face's tree listing. Throws when it cannot be read. */
export async function repoSizeBytes(repo: string, fetcher: typeof fetch = fetch): Promise<number> {
  const res = await fetcher(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  const tree = (await res.json()) as Array<{ type?: string; size?: number }>;
  return tree.filter((item) => item.type === 'file').reduce((sum, item) => sum + (item.size ?? 0), 0);
}

export function hfCacheDirOf(repo: string): string {
  const home = process.env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface');
  return path.join(home, 'hub', `models--${repo.replace('/', '--')}`);
}

/** Bytes already in the Hugging Face cache for this repository, partial files included. */
export function downloadedBytes(repo: string): number {
  const walk = (dir: string): number => {
    if (!existsSync(dir)) return 0;
    return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
      const full = path.join(dir, entry.name);
      return sum + (entry.isDirectory() ? walk(full) : statSync(full).size);
    }, 0);
  };
  return walk(hfCacheDirOf(repo));
}

/** Free bytes on the disk that holds the nearest existing folder. */
export async function freeBytesAt(dir: string): Promise<number> {
  let here = dir;
  while (!existsSync(here) && path.dirname(here) !== here) here = path.dirname(here);
  const info = await statfs(here);
  return Number(info.bavail) * Number(info.bsize);
}

function pythonIsNewEnough(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10));
  return major > 3 || (major === 3 && minor >= 11);
}

export interface PlanInput {
  python: PythonInfo;
  fetch?: typeof fetch;
  freeBytes?: () => Promise<number>;
}

export interface LocalSetupView {
  model: typeof ZIMAGE_TURBO;
  steps: LocalStep[];
  sizeBytes: number | null;
  freeBytes: number;
  enoughSpace: boolean;
  downloadedBytes: number;
  pythonVersion: string;
  pythonOk: boolean;
  status: 'idle' | 'running' | 'done' | 'failed' | 'stopped';
  error: string | null;
  setUp: boolean;
}

interface LocalState {
  status: LocalSetupView['status'];
  error: string | null;
  run: Promise<void> | null;
  abort: AbortController | null;
  done: Set<LocalStepId>;
}
const state = processShared('media.localSetup', (): LocalState => ({ status: 'idle', error: null, run: null, abort: null, done: new Set() }));

export function resetLocalSetupForTests(): void {
  state.status = 'idle';
  state.error = null;
  state.run = null;
  state.abort = null;
  state.done = new Set();
}

export function isLocalSetUp(): boolean {
  if (!existsSync(pythonOf(venvOf()))) return false;
  try {
    return (JSON.parse(readFileSync(readyFile(), 'utf8')) as { model?: string; mflux?: string }).model === ZIMAGE_TURBO.id;
  } catch {
    return false;
  }
}

/** The one line that says why a yes is not possible now, or null when it is. */
export function planProblem(view: Pick<LocalSetupView, 'pythonOk' | 'pythonVersion' | 'sizeBytes' | 'enoughSpace' | 'freeBytes' | 'setUp'>): string | null {
  if (!view.pythonOk) return `Set up needs Python 3.11 or newer; this Mac has ${view.pythonVersion}. Install it with brew install python@3.12, then try again.`;
  if (view.sizeBytes === null) return 'Codoptic could not read the download size from Hugging Face, so it cannot say how much to download. Check the internet connection and try again.';
  if (!view.enoughSpace) return `Set up needs about ${Math.ceil((view.sizeBytes + SPARE_BYTES) / GB)} GB free on this Mac; there is ${Math.floor(view.freeBytes / GB)} GB. Free some space first.`;
  return null;
}

export async function localSetupView(input: PlanInput): Promise<LocalSetupView> {
  const plan = buildLocalPlan(input);
  const sizeBytes = await repoSizeBytes(ZIMAGE_TURBO.repo, input.fetch).catch(() => null);
  const freeBytes = await (input.freeBytes ?? (() => freeBytesAt(mediaRoot())))();
  const enoughSpace = sizeBytes === null ? false : freeBytes >= sizeBytes + SPARE_BYTES;
  return {
    model: ZIMAGE_TURBO,
    steps: plan.steps,
    sizeBytes,
    freeBytes,
    enoughSpace,
    downloadedBytes: downloadedBytes(ZIMAGE_TURBO.repo),
    pythonVersion: input.python.version,
    pythonOk: pythonIsNewEnough(input.python.version),
    status: state.status,
    error: state.error,
    setUp: isLocalSetUp(),
  };
}

/** The default runner: a real process, which Stop can end. Its output goes nowhere the person reads. */
export const runStep: Runner = (argv, onLine, signal) =>
  new Promise((resolve) => {
    const [program = '', ...args] = argv;
    const child = spawn(program, args, { env: { ...process.env, PYTHONUNBUFFERED: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const feed = (chunk: Buffer) => { for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) onLine(line.trim()); };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    const stopIt = () => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5_000).unref(); };
    if (signal.aborted) stopIt();
    signal.addEventListener('abort', stopIt, { once: true });
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });

export interface StartInput extends PlanInput {
  approved: boolean;
  /** The size the person read in the plan. A different size now means the plan is out of date. */
  approvedBytes?: number;
}

/** Starts the steps, only after a yes to the plan as it is now. Finished steps are kept when a run is stopped. */
export async function startLocalSetup(input: StartInput, opts: { run?: Runner; waitForRun?: boolean } = {}): Promise<{ started: boolean; why?: string }> {
  if (!input.approved) return { started: false };
  if (state.status === 'running') return { started: false };
  const view = await localSetupView(input);
  const problem = planProblem(view);
  if (problem) return { started: false, why: problem };
  if (input.approvedBytes !== view.sizeBytes) return { started: false, why: 'The download size has changed since you read the plan. Read it again before you say yes.' };
  const run = opts.run ?? runStep;
  const plan = buildLocalPlan(input);
  const abort = new AbortController();
  state.status = 'running';
  state.error = null;
  state.abort = abort;
  state.run = (async () => {
    for (const step of plan.steps) {
      if (abort.signal.aborted) break;
      if (state.done.has(step.id)) continue;
      const code = await run(step.argv, () => undefined, abort.signal).catch(() => 1);
      if (abort.signal.aborted) break;
      if (code !== 0) {
        state.status = 'failed';
        state.error = FAILURE[step.id];
        state.abort = null;
        return;
      }
      state.done.add(step.id);
    }
    if (abort.signal.aborted) {
      state.status = 'stopped';
      state.error = STOPPED;
      state.abort = null;
      return;
    }
    mkdirSync(path.dirname(readyFile()), { recursive: true });
    writeFileSync(readyFile(), JSON.stringify({ model: ZIMAGE_TURBO.id, mflux: MFLUX_VERSION, checkedAt: new Date().toISOString() }));
    state.done = new Set();
    state.status = 'done';
    state.abort = null;
  })().finally(() => {
    state.run = null;
  });
  if (opts.waitForRun) await state.run;
  return { started: true };
}

/** Stops the step that is running and waits until it has ended. The finished steps are kept for the next yes. */
export async function stopLocalSetup(): Promise<void> {
  if (!state.abort) return;
  state.abort.abort();
  await state.run;
}
