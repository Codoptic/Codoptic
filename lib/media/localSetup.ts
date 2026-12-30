/**
 * Set up on this Mac for Z-Image Turbo, through mflux. The person reads the plan first: the download size from Hugging Face,
 * the free space, the licences and the Python needed. One yes runs it, Stop ends the step that is running, and a later yes carries
 * on past the steps that finished.
 *
 * What is downloaded is a community conversion, not the original: mflux-community/z-image-turbo-mflux-q8 (or -q4 on a Mac with
 * 16 GB of memory or less), both Apache-2.0, made from Tongyi-MAI/Z-Image-Turbo (Apache-2.0) for mflux. The quantisation is
 * stored in those weights, so no quantize flag is passed. Each is pinned to a commit. mflux is pinned to 0.25.0 (MIT, Python 3.11
 * or newer). The sizes are read from Hugging Face when the plan is shown, never assumed here.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { childEnv } from './childEnv';
import { defaultRunnerDeps, LocalRunner } from './localRunner';
import { materialiseRunnerScript } from './runnerScript';
import { mediaRoot } from './store';

/** Stands in for a local address when this Mac's own set up is ready: the runner asks for the live address when a picture is made. */
export const MANAGED_LOCAL = 'managed-on-this-mac';

/** The address the picture code should use for the local model: the managed one when set up, else the one the person typed. */
export function localEndpointFor(settings: { localEndpoint?: string }): string {
  return isLocalSetUp() ? MANAGED_LOCAL : settings.localEndpoint ?? '';
}

/** The one runner of this app, shared by every copy of the modules (see processShared). */
export function localRunner(): LocalRunner {
  return processShared('media.localRunner', () => new LocalRunner(defaultRunnerDeps(pythonOf(venvOf()), materialiseRunnerScript(path.join(mediaRoot(), 'local-runner')), modelFolder)));
}

export const MFLUX_VERSION = '0.25.0';

/** Community conversions for mflux, published by mflux-community. Each is pinned to the commit checked when this was written. */
export const ZIMAGE_VARIANTS = {
  q8: { level: 'q8', repo: 'mflux-community/z-image-turbo-mflux-q8', revision: '4ccff28917346aa9daae49cd3c477cf5260a242c' },
  q4: { level: 'q4', repo: 'mflux-community/z-image-turbo-mflux-q4', revision: 'f427e257d8e6ffa03edd4d9ac554a05809da456c' },
} as const;
export type ZImageVariant = (typeof ZIMAGE_VARIANTS)[keyof typeof ZIMAGE_VARIANTS];

/** q4 on a Mac with 16 GB of memory or less, otherwise q8. */
export function variantFor(totalMemoryBytes: number): ZImageVariant {
  return totalMemoryBytes <= 16 * 1024 ** 3 ? ZIMAGE_VARIANTS.q4 : ZIMAGE_VARIANTS.q8;
}

export const ZIMAGE_TURBO = {
  id: 'local/z-image-turbo',
  label: 'Z-Image Turbo on this Mac',
  upstream: 'Tongyi-MAI/Z-Image-Turbo',
  upstreamLicence: 'Apache-2.0',
  community: 'a community conversion for mflux (mflux-community), made from the upstream model',
  licence: 'Apache-2.0',
  runtime: `mflux ${MFLUX_VERSION}`,
  runtimeLicence: 'MIT',
} as const;

/** Room kept free beyond the download itself, for the model cache and the pictures. */
const SPARE_BYTES = 2e9;
/** Decimal gigabytes, as Finder and Hugging Face show them. */
export const GB = 1e9;
const SIZE_TTL_MS = 60 * 60_000;

export type LocalStepId = 'venv' | 'pip' | 'install' | 'weights';
export interface LocalStep { id: LocalStepId; label: string; argv: string[] }
export interface LocalPlan { venv: string; steps: LocalStep[]; variant: ZImageVariant }
/** Called with each line the step prints; `from` says whether it came from stdout or stderr. */
export type Runner = (argv: string[], onLine: (line: string, from: 'out' | 'err') => void, signal: AbortSignal) => Promise<number>;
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

interface Ready { model?: string; mflux?: string; repo?: string; revision?: string; snapshotPath?: string }
function readReady(): Ready | null {
  try {
    return JSON.parse(readFileSync(readyFile(), 'utf8')) as Ready;
  } catch {
    return null;
  }
}

/** The folder the set up fetched the model into, or null when the set up has not finished. */
export function modelFolder(): string | null {
  const ready = readReady();
  return ready?.snapshotPath && existsSync(ready.snapshotPath) ? ready.snapshotPath : null;
}

export function buildLocalPlan(input: { python: { command: string } }, variant: ZImageVariant = variantFor(os.totalmem())): LocalPlan {
  const venv = venvOf();
  const py = pythonOf(venv);
  return {
    venv,
    variant,
    steps: [
      { id: 'venv', label: `Make a Python environment in ${venv}`, argv: [input.python.command, '-m', 'venv', venv] },
      { id: 'pip', label: 'Update pip inside that environment', argv: [py, '-m', 'pip', 'install', '--upgrade', 'pip'] },
      { id: 'install', label: `Install mflux ${MFLUX_VERSION} (MIT licence) from PyPI`, argv: [py, '-m', 'pip', 'install', `mflux==${MFLUX_VERSION}`] },
      {
        id: 'weights',
        label: `Download ${variant.repo} at commit ${variant.revision.slice(0, 7)} (Apache-2.0), a community conversion of ${ZIMAGE_TURBO.upstream}`,
        argv: [
          py,
          '-c',
          'import sys; from huggingface_hub import snapshot_download; print(snapshot_download(repo_id=sys.argv[1], revision=sys.argv[2]))',
          variant.repo,
          variant.revision,
        ],
      },
    ],
  };
}

const sizeCache = processShared('media.localSetupSize', () => new Map<string, { bytes: number; at: number }>());

/** Forgets the sizes read so far. Tests use it; the app reads Hugging Face at most once an hour per repository. */
export function clearSizeCacheForTests(): void {
  sizeCache.clear();
}

/** The download size: the files of the repository, read from Hugging Face's tree listing. Throws when it cannot be read. */
export async function repoSizeBytes(repo: string, fetcher: typeof fetch = fetch, now: number = Date.now()): Promise<number> {
  const hit = sizeCache.get(repo);
  if (hit && now - hit.at < SIZE_TTL_MS) return hit.bytes;
  const res = await fetcher(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  const tree = (await res.json()) as Array<{ type?: string; size?: number }>;
  const bytes = tree.filter((item) => item.type === 'file').reduce((sum, item) => sum + (item.size ?? 0), 0);
  sizeCache.set(repo, { bytes, at: now });
  return bytes;
}

export function hfCacheDirOf(repo: string): string {
  const home = process.env.HF_HOME || path.join(os.homedir(), '.cache', 'huggingface');
  return path.join(home, 'hub', `models--${repo.replace('/', '--')}`);
}

/**
 * Bytes already downloaded for this repository. Only the blobs folder is counted: each file is stored there once, and the
 * snapshot folders hold links to those same blobs, so counting them too would count everything twice.
 */
export function downloadedBytes(repo: string): number {
  const walk = (dir: string): number => {
    if (!existsSync(dir)) return 0;
    return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
      const full = path.join(dir, entry.name);
      return sum + (entry.isDirectory() ? walk(full) : statSync(full).size);
    }, 0);
  };
  return walk(path.join(hfCacheDirOf(repo), 'blobs'));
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
  /** Memory of this Mac, for choosing the variant. Defaults to the real figure. */
  totalMemoryBytes?: number;
}

export interface LocalSetupView {
  model: typeof ZIMAGE_TURBO;
  variant: ZImageVariant;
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
  snapshotPath: string | null;
}
const state = processShared('media.localSetup', (): LocalState => ({ status: 'idle', error: null, run: null, abort: null, done: new Set(), snapshotPath: null }));

export function resetLocalSetupForTests(): void {
  state.status = 'idle';
  state.error = null;
  state.run = null;
  state.abort = null;
  state.done = new Set();
  state.snapshotPath = null;
}

export function isLocalSetUp(): boolean {
  if (!existsSync(pythonOf(venvOf()))) return false;
  const ready = readReady();
  return ready?.model === ZIMAGE_TURBO.id && modelFolder() !== null;
}

/** The one line that says why a yes is not possible now, or null when it is. */
export function planProblem(view: Pick<LocalSetupView, 'pythonOk' | 'pythonVersion' | 'sizeBytes' | 'enoughSpace' | 'freeBytes' | 'setUp'>): string | null {
  if (!view.pythonOk) return `Set up needs Python 3.11 or newer; this Mac has ${view.pythonVersion}. Install it with brew install python@3.12, then try again.`;
  if (view.sizeBytes === null) return 'Codoptic could not read the download size from Hugging Face, so it cannot say how much to download. Check the internet connection and try again.';
  if (!view.enoughSpace) return `Set up needs about ${Math.ceil((view.sizeBytes + SPARE_BYTES) / GB)} GB free on this Mac; there is ${Math.floor(view.freeBytes / GB)} GB. Free some space first.`;
  return null;
}

export async function localSetupView(input: PlanInput): Promise<LocalSetupView> {
  const variant = variantFor(input.totalMemoryBytes ?? os.totalmem());
  const sizeBytes = await repoSizeBytes(variant.repo, input.fetch).catch(() => null);
  const freeBytes = await (input.freeBytes ?? (() => freeBytesAt(mediaRoot())))();
  const enoughSpace = sizeBytes === null ? false : freeBytes >= sizeBytes + SPARE_BYTES;
  return {
    model: ZIMAGE_TURBO,
    variant,
    steps: buildLocalPlan(input, variant).steps,
    sizeBytes,
    freeBytes,
    enoughSpace,
    downloadedBytes: downloadedBytes(variant.repo),
    pythonVersion: input.python.version,
    pythonOk: pythonIsNewEnough(input.python.version),
    status: state.status,
    error: state.error,
    setUp: isLocalSetUp(),
  };
}

/** The default runner: a real process, which Stop can end. It gets only an allow-listed environment, never the API keys. */
export const runStep: Runner = (argv, onLine, signal) =>
  new Promise((resolve) => {
    const [program = '', ...args] = argv;
    const child = nodeSpawn(program, args, { env: childEnv({ PIP_DISABLE_PIP_VERSION_CHECK: '1' }), stdio: ['ignore', 'pipe', 'pipe'] });
    const feed = (from: 'out' | 'err') => (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) onLine(line.trim(), from);
    };
    child.stdout.on('data', feed('out'));
    child.stderr.on('data', feed('err'));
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
  const plan = buildLocalPlan(input, view.variant);
  const abort = new AbortController();
  state.status = 'running';
  state.error = null;
  state.abort = abort;
  state.run = (async () => {
    for (const step of plan.steps) {
      if (abort.signal.aborted) break;
      if (state.done.has(step.id)) continue;
      let lastOut = '';
      const code = await run(step.argv, (line, from) => { if (from === 'out') lastOut = line; }, abort.signal).catch(() => 1);
      if (abort.signal.aborted) break;
      if (code !== 0 || (step.id === 'weights' && !lastOut)) {
        state.status = 'failed';
        state.error = FAILURE[step.id];
        state.abort = null;
        return;
      }
      if (step.id === 'weights') state.snapshotPath = lastOut;
      state.done.add(step.id);
    }
    if (abort.signal.aborted) {
      state.status = 'stopped';
      state.error = STOPPED;
      state.abort = null;
      return;
    }
    mkdirSync(path.dirname(readyFile()), { recursive: true });
    const ready: Ready = {
      model: ZIMAGE_TURBO.id,
      mflux: MFLUX_VERSION,
      repo: plan.variant.repo,
      revision: plan.variant.revision,
      snapshotPath: state.snapshotPath ?? undefined,
    };
    writeFileSync(readyFile(), JSON.stringify({ ...ready, checkedAt: new Date().toISOString() }));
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
