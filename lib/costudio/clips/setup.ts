/**
 * Set up "Make a real clip" on this Mac. The person reads the plan first (sizes from Hugging Face, free space, licences, the
 * Python needed). One yes runs the six steps, Stop ends the step that is running, and a later yes carries on past the steps that
 * finished. The three routes (GET the view, POST a yes, POST stop) are plain functions here; the route files only call them.
 * Nothing is downloaded or run until a yes to the plan as it is now.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { z } from 'zod';
import { processShared } from '@/lib/processShared';
import { downloadedBytes, freeBytesAt, GB, runStep, type PythonInfo, type Runner } from '@/lib/media/localSetup';
import { mediaRoot } from '@/lib/media/store';
import { CLIP_MEMORY_GB, CLIP_NOT_SET_UP, type ClipSetupView } from './view';
import { buildClipPlan, CLIP_MODEL, CLIP_PROGRAM, CLIP_TOKENIZER, clipPythonPath, clipRoot, type ClipStepId } from './plan';

/** Room kept free beyond the download itself, for the caches and the clips. */
const SPARE_BYTES = 2 * GB;
const SIZE_TTL_MS = 60 * 60_000;

export interface ClipSetupInput {
  python: PythonInfo | null;
  fetch?: typeof fetch;
  freeBytes?: () => Promise<number>;
  /** Defaults to this computer's own figures; tests pass their own. */
  platform?: NodeJS.Platform;
  arch?: string;
  totalMemoryBytes?: number;
}

export interface StartInput extends ClipSetupInput {
  approved: boolean;
  /** The download size the person read in the plan. A different size now means the plan is out of date. */
  approvedBytes?: number | null;
}

export interface StartOptions {
  run?: Runner;
  waitForRun?: boolean;
}

const FAILURE: Record<ClipStepId, string> = {
  venv: 'The Python environment could not be made. Check that Python 3.11 or newer is installed, then try again.',
  pip: 'pip could not be updated. Check the internet connection, then try again.',
  packages: 'The clip packages could not be installed. Check the internet connection, then try again.',
  program: 'mlx-video could not be installed. Check the internet connection, then try again.',
  model: 'The FastWan model could not be downloaded. Check the internet connection and the free disk space, then try again.',
  tokenizer: 'The tokenizer files could not be downloaded. Check the internet connection, then try again.',
};
const STOPPED = 'Set up was stopped. Press Yes to carry on from the step that was not finished.';

const LICENCES = [
  `${CLIP_MODEL.repo}: ${CLIP_MODEL.licence}, the model`,
  `${CLIP_PROGRAM.repo}: ${CLIP_PROGRAM.licence}, the program that runs the model`,
  `${CLIP_TOKENIZER.repo}: the tokenizer files, under the licence stated on its Hugging Face page`,
  'The Python packages: each has its own licence, stated on its package page',
];

interface Ready { model: string; revision: string; modelPath: string; tokenizerPath: string; checkedAt: string }

export const clipReadyFile = (): string => `${clipRoot()}/ready.json`;

function readReady(): Ready | null {
  try {
    return JSON.parse(readFileSync(clipReadyFile(), 'utf8')) as Ready;
  } catch {
    return null;
  }
}

/** The folder of the model, once set up; null when it is not. */
export function clipModelPath(): string | null {
  const ready = readReady();
  return ready && ready.model === CLIP_MODEL.id && existsSync(ready.modelPath) ? ready.modelPath : null;
}

/** The folder of the tokenizer files, once set up; null when it is not. */
export function clipTokenizerPath(): string | null {
  const ready = readReady();
  return ready && existsSync(ready.tokenizerPath) ? ready.tokenizerPath : null;
}

/** True when the set-up finished and its files and Python are still here. */
export function isClipReady(): boolean {
  return existsSync(clipPythonPath()) && clipModelPath() !== null && clipTokenizerPath() !== null;
}

/** The one reason this computer can never make clips, or null. Only Apple silicon with at least 32 GB qualifies. */
export function clipCannotReason(input: { platform?: NodeJS.Platform; arch?: string; totalMemoryBytes?: number }): string | null {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? os.arch();
  const memory = input.totalMemoryBytes ?? os.totalmem();
  if (platform !== 'darwin' || arch !== 'arm64') return 'Make a real clip runs on a Mac with Apple silicon (M1 or newer). This computer is not one.';
  if (memory < CLIP_MEMORY_GB * GB) return `Make a real clip needs ${CLIP_MEMORY_GB} GB of memory on this Mac; this one has ${Math.round(memory / GB)} GB.`;
  return null;
}

const sizeCache = processShared('costudio.clipSetupSize', () => new Map<string, { bytes: number; at: number }>());

/** Forgets the sizes read so far. Tests use it. */
export function clearClipSizeCacheForTests(): void {
  sizeCache.clear();
}

/** The bytes of the files of a repository, read from Hugging Face's tree listing; `keep` picks the files that count. */
async function treeBytes(repo: string, revision: string, keep: (file: string) => boolean, fetcher: typeof fetch, now = Date.now()): Promise<number> {
  const key = `${repo}:${revision}:${keep.toString()}`;
  const hit = sizeCache.get(key);
  if (hit && now - hit.at < SIZE_TTL_MS) return hit.bytes;
  const res = await fetcher(`https://huggingface.co/api/models/${repo}/tree/${revision}?recursive=true`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status}`);
  const tree = (await res.json()) as Array<{ type?: string; path?: string; size?: number }>;
  const bytes = tree.filter((item) => item.type === 'file' && keep(item.path ?? '')).reduce((sum, item) => sum + (item.size ?? 0), 0);
  sizeCache.set(key, { bytes, at: now });
  return bytes;
}

/** The download: every file of the model, plus the tokenizer files of google/umt5-xxl. Null when Hugging Face cannot say. */
async function downloadBytesOf(fetcher: typeof fetch): Promise<number | null> {
  try {
    const model = await treeBytes(CLIP_MODEL.repo, CLIP_MODEL.revision, () => true, fetcher);
    const tokenizerFile = /(^|\/)(tokenizer[^/]*|spiece\.model|special_tokens_map\.json|config\.json)$/;
    const tokenizer = await treeBytes(CLIP_TOKENIZER.repo, CLIP_TOKENIZER.revision, (file) => tokenizerFile.test(file), fetcher);
    return model + tokenizer;
  } catch {
    return null;
  }
}

function pythonIsNewEnough(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10));
  return major > 3 || (major === 3 && minor >= 11);
}

interface RunState {
  status: 'idle' | 'running' | 'done' | 'failed' | 'stopped';
  says: string | null;
  run: Promise<void> | null;
  abort: AbortController | null;
  done: Set<ClipStepId>;
  /** The folders the two downloads printed. Kept across runs, so a carried-on set-up still knows the steps that finished. */
  paths: { model?: string; tokenizer?: string };
  /** The 1-based number and label of the step that is running. */
  stepNumber: number;
  stepLabel: string | null;
  stepId: ClipStepId | null;
}
const state = processShared('costudio.clipSetup', (): RunState => ({ status: 'idle', says: null, run: null, abort: null, done: new Set(), paths: {}, stepNumber: 0, stepLabel: null, stepId: null }));

export function resetClipSetupForTests(): void {
  state.status = 'idle';
  state.says = null;
  state.run = null;
  state.abort = null;
  state.done = new Set();
  state.paths = {};
  state.stepNumber = 0;
  state.stepLabel = null;
  clearClipSizeCacheForTests();
}

/** How much of the model has arrived, while it is being fetched. Uses only the size already read for the plan. */
function downloadLine(): string | null {
  if (state.stepId !== 'model') return null;
  const total = [...sizeCache.entries()].find(([key]) => key.startsWith(`${CLIP_MODEL.repo}:`))?.[1].bytes;
  if (!total) return null;
  const gb = (n: number) => (n / GB).toFixed(1);
  return `Downloading the model: ${gb(Math.min(downloadedBytes(CLIP_MODEL.repo), total))} of ${gb(total)} GB`;
}

/** The view the screens read: what a yes would do, or how far the set-up is. Nothing is installed here. */
export async function clipSetupView(input: ClipSetupInput): Promise<ClipSetupView> {
  const plan = buildClipPlan({ command: input.python?.command ?? 'python3' });
  const base = {
    downloadBytes: null as number | null,
    freeBytes: null as number | null,
    memoryNeededGb: CLIP_MEMORY_GB,
    step: null as string | null,
    stepNumber: 0,
    steps: plan.steps.length,
    says: null as string | null,
    licences: [...LICENCES],
  };
  const cannot = clipCannotReason(input);
  if (cannot) return { ...base, state: 'cannot', why: cannot };
  if (state.status === 'running') {
    return { ...base, state: 'settingUp', why: null, step: state.stepLabel, stepNumber: state.stepNumber, says: downloadLine() ?? state.stepLabel };
  }
  if (isClipReady()) return { ...base, state: 'ready', why: null };
  const fetcher = input.fetch ?? fetch;
  const downloadBytes = await downloadBytesOf(fetcher);
  const freeBytes = await (input.freeBytes ?? (() => freeBytesAt(mediaRoot())))();
  const why = planWhy({ python: input.python, downloadBytes, freeBytes });
  return { ...base, state: 'notSetUp', why, downloadBytes, freeBytes, says: state.says };
}

/** The one line that says why a yes is not possible now, or null when it is. */
function planWhy(input: { python: PythonInfo | null; downloadBytes: number | null; freeBytes: number }): string | null {
  if (!input.python || !pythonIsNewEnough(input.python.version)) {
    const found = input.python ? `this Mac has ${input.python.version}` : 'no Python was found';
    return `Set up needs Python 3.11 or newer; ${found}. Install it with brew install python@3.12, then try again.`;
  }
  if (input.downloadBytes === null) return 'Codoptic could not read the download size from Hugging Face, so it cannot say how much to download. Check the internet connection and try again.';
  if (input.freeBytes < input.downloadBytes + SPARE_BYTES) {
    return `Set up needs about ${Math.ceil((input.downloadBytes + SPARE_BYTES) / GB)} GB free on this Mac; there is ${Math.floor(input.freeBytes / GB)} GB. Free some space first.`;
  }
  return null;
}

/** The one plain line that says why a clip cannot be asked for right now, or null when one can. Reads no network. */
export function clipNotReadyReason(input: { platform?: NodeJS.Platform; arch?: string; totalMemoryBytes?: number }): string | null {
  const cannot = clipCannotReason(input);
  if (cannot) return cannot;
  if (state.status === 'running') return 'Set up is still running. Wait for it to finish, then ask again.';
  return isClipReady() ? null : CLIP_NOT_SET_UP;
}

/** Starts the steps, only after a yes to the plan as it is now. Finished steps are kept when a run is stopped. */
export async function startClipSetup(input: StartInput, opts: StartOptions = {}): Promise<{ started: boolean; why?: string }> {
  if (!input.approved) return { started: false };
  if (state.status === 'running') return { started: false };
  const view = await clipSetupView(input);
  if (view.state === 'cannot' || view.state === 'ready') return { started: false, ...(view.why ? { why: view.why } : {}) };
  if (view.why) return { started: false, why: view.why };
  if (input.approvedBytes !== undefined && input.approvedBytes !== null && input.approvedBytes !== view.downloadBytes) {
    return { started: false, why: 'The download size has changed since you read the plan. Read it again before you say yes.' };
  }
  const run = opts.run ?? runStep;
  const plan = buildClipPlan({ command: input.python!.command });
  const abort = new AbortController();
  state.status = 'running';
  state.says = null;
  state.abort = abort;
  state.run = (async () => {
    for (const [index, step] of plan.steps.entries()) {
      if (abort.signal.aborted) break;
      if (state.done.has(step.id)) continue;
      state.stepNumber = index + 1;
      state.stepLabel = step.label;
      state.stepId = step.id;
      let lastOut = '';
      const code = await run(step.argv, (line, from) => { if (from === 'out') lastOut = line; }, abort.signal).catch(() => 1);
      if (abort.signal.aborted) break;
      if (code !== 0 || ((step.id === 'model' || step.id === 'tokenizer') && !lastOut)) {
        state.status = 'failed';
        state.says = FAILURE[step.id];
        state.abort = null;
        state.stepNumber = 0;
        state.stepLabel = null;
        return;
      }
      if (step.id === 'model') state.paths.model = lastOut;
      if (step.id === 'tokenizer') state.paths.tokenizer = lastOut;
      state.done.add(step.id);
    }
    state.stepNumber = 0;
    state.stepLabel = null;
    if (abort.signal.aborted) {
      state.status = 'stopped';
      state.says = STOPPED;
      state.abort = null;
      return;
    }
    mkdirSync(clipRoot(), { recursive: true });
    const ready: Ready = {
      model: CLIP_MODEL.id,
      revision: CLIP_MODEL.revision,
      modelPath: state.paths.model ?? '',
      tokenizerPath: state.paths.tokenizer ?? '',
      checkedAt: new Date().toISOString(),
    };
    writeFileSync(clipReadyFile(), JSON.stringify(ready));
    state.done = new Set();
    state.paths = {};
    state.status = 'done';
    state.says = null;
    state.abort = null;
  })().finally(() => {
    state.run = null;
    state.stepId = null;
  });
  if (opts.waitForRun) await state.run;
  return { started: true };
}

/** Stops the step that is running and waits until it has ended. Finished steps are kept for the next yes. */
export async function stopClipSetup(): Promise<boolean> {
  if (!state.abort) return false;
  state.abort.abort();
  await state.run;
  return true;
}

const StartBody = z.strictObject({
  yes: z.boolean(),
  approvedBytes: z.number().int().nonnegative().nullable().optional(),
});

export interface RouteResult { status: number; body: unknown }

/** GET /api/costudio/clips/setup: the view. */
export async function clipSetupGet(input: ClipSetupInput): Promise<RouteResult> {
  return { status: 200, body: await clipSetupView(input) };
}

/** POST /api/costudio/clips/setup: a yes starts it (or carries on); anything else does nothing. */
export async function clipSetupStart(body: unknown, deps: ClipSetupInput & StartOptions): Promise<RouteResult> {
  const parsed = StartBody.safeParse(body ?? {});
  if (!parsed.success) return { status: 400, body: { error: { code: 'bad_request', message: 'Say yes to start the set up.' } } };
  if (!parsed.data.yes) return { status: 200, body: { started: false } };
  const out = await startClipSetup({ ...deps, approved: true, approvedBytes: parsed.data.approvedBytes }, { run: deps.run, waitForRun: deps.waitForRun });
  if (!out.started && out.why) return { status: 409, body: { started: false, error: { code: 'not_ready', message: out.why } } };
  return { status: 200, body: { started: out.started } };
}

/** POST /api/costudio/clips/setup/stop: ends the step that is running, if any. */
export async function clipSetupStop(): Promise<RouteResult> {
  return { status: 200, body: { stopped: await stopClipSetup() } };
}
