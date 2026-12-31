// @vitest-environment node
/** "Make a real clip" set-up on this Mac: the plan, the sizes, the three routes, Stop and carry on. Every step is a fake. */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { clearClipSizeCacheForTests } from '../setup';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildClipPlan, CLIP_MODEL, CLIP_PIP_PINS, CLIP_PROGRAM_ZIP, CLIP_TOKENIZER, clipPythonPath } from '../plan';
import {
  clipNotReadyReason, clipReadyFile, clipSetupGet, clipSetupStart, clipSetupStop, clipSetupView, isClipReady, resetClipSetupForTests, startClipSetup, stopClipSetup, clipModelPath, clipTokenizerPath,
} from '../setup';
import type { Runner } from '@/lib/media/localSetup';

const GB = 1e9;
let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'clip-setup-'));
  process.env.CODOPTIC_STATE_DIR = root;
  process.env.HF_HOME = path.join(root, 'hf');
  resetClipSetupForTests();
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  delete process.env.HF_HOME;
  rmSync(root, { recursive: true, force: true });
});

const PY = { command: 'python3.12', version: '3.12.4' };
const MAC = { platform: 'darwin' as const, arch: 'arm64' as const, totalMemoryBytes: 48 * GB };
const MODEL_TREE = [{ path: 'model.safetensors', size: 20 * GB, type: 'file' }, { path: 'README.md', size: 1000, type: 'file' }];
const TOKENIZER_TREE = [{ path: 'spiece.model', size: 4 * GB / 1000, type: 'file' }, { path: 'tokenizer.json', size: 1000, type: 'file' }, { path: 'pytorch_model.bin', size: 9 * GB, type: 'file' }];
const fakeFetch = vi.fn(async (url: string | URL | Request) => {
  const text = String(url);
  const tree = text.includes(CLIP_TOKENIZER.repo) ? TOKENIZER_TREE : MODEL_TREE;
  return new Response(JSON.stringify(tree), { status: 200 });
}) as unknown as typeof fetch;
const roomy = async () => 500 * GB;

describe('the plan shown before a yes', () => {
  it('pins every version and names the model, the tokenizer and the program at their commits', () => {
    const plan = buildClipPlan(PY);
    expect(CLIP_MODEL.repo).toBe('lBroth/FastWan2.2-TI2V-5B-MLX');
    expect(CLIP_MODEL.revision).toBe('de2998ac446581895089ae363f4dcc0c02ca9ea2');
    expect(CLIP_PROGRAM_ZIP).toBe('https://github.com/Blaizzy/mlx-video/archive/87db56a51758fefb748a359b90a5283bb8ba4837.zip');
    expect(CLIP_TOKENIZER).toMatchObject({ repo: 'google/umt5-xxl', revision: '66cb9e7e85526fe440a945569e42c72fb6cbc0ad' });
    expect(plan.steps.map((s) => s.id)).toEqual(['venv', 'pip', 'packages', 'program', 'model', 'tokenizer']);
    const packages = plan.steps.find((s) => s.id === 'packages')!.argv.join(' ');
    for (const pin of ['mlx==0.33.0', 'numpy==2.6.0', 'transformers==5.27.1', 'opencv-python-headless==5.1.0.95', 'imageio-ffmpeg==0.8.2']) {
      expect(packages).toContain(pin);
      expect(CLIP_PIP_PINS).toContain(pin);
    }
    expect(packages).toContain('--only-binary=:all:');
    expect(plan.steps.find((s) => s.id === 'program')!.argv).toEqual(expect.arrayContaining(['--no-deps', CLIP_PROGRAM_ZIP]));
    expect(plan.steps.find((s) => s.id === 'model')!.argv.join(' ')).toContain(CLIP_MODEL.revision);
    expect(plan.steps.find((s) => s.id === 'tokenizer')!.argv.join(' ')).toContain('allow_patterns');
  });

  it('says a Mac that is not Apple silicon, or has under 32 GB, can never make clips', async () => {
    const intel = await clipSetupView({ python: PY, platform: 'darwin', arch: 'x64', totalMemoryBytes: 48 * GB, fetch: fakeFetch, freeBytes: roomy });
    expect(intel.state).toBe('cannot');
    expect(intel.why).toContain('Apple silicon');
    const small = await clipSetupView({ python: PY, platform: 'darwin', arch: 'arm64', totalMemoryBytes: 16 * GB, fetch: fakeFetch, freeBytes: roomy });
    expect(small.state).toBe('cannot');
    expect(small.why).toContain('32 GB');
    expect(small.memoryNeededGb).toBe(32);
  });

  it('reads the download size from Hugging Face: the model plus the tokenizer files only', async () => {
    const view = await clipSetupView({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(view.state).toBe('notSetUp');
    expect(view.why).toBeNull();
    expect(view.downloadBytes).toBe(20 * GB + 1000 + 4 * GB / 1000 + 1000);
    expect(view.steps).toBe(6);
    expect(view.licences.join(' ')).toContain('Apache-2.0');
    expect(view.licences.join(' ')).toContain('MIT');
  });

  it('blocks a yes with a plain line when there is too little free space or no size', async () => {
    const full = await clipSetupView({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: async () => 5 * GB });
    expect(full.why).toContain('free');
    clearClipSizeCacheForTests();
    const offline = await clipSetupView({ python: PY, ...MAC, fetch: (async () => new Response('no', { status: 503 })) as unknown as typeof fetch, freeBytes: roomy });
    expect(offline.downloadBytes).toBeNull();
    expect(offline.why).toContain('download size');
  });

  it('blocks a yes when no Python 3.11 or newer is found', async () => {
    const view = await clipSetupView({ python: null, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(view.state).toBe('notSetUp');
    expect(view.why).toContain('Python 3.11');
  });
});

describe('the set-up run', () => {
  /** A runner that finishes every step, and prints the folder for the two downloads. */
  function goodRunner(calls: string[][]): Runner {
    return async (argv, onLine) => {
      calls.push(argv);
      if (argv[1] === '-m' && argv[2] === 'venv') {
        mkdirSync(path.dirname(clipPythonPath()), { recursive: true });
        writeFileSync(clipPythonPath(), '');
      }
      if (argv.some((a) => a.includes('snapshot_download'))) {
        const folder = path.join(root, 'snap', argv[argv.length - 2]!.replace('/', '--'));
        mkdirSync(folder, { recursive: true });
        onLine(folder, 'out');
      }
      return 0;
    };
  }

  it('is refused without a yes, and does nothing', async () => {
    const calls: string[][] = [];
    const out = await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: false }, { run: goodRunner(calls) });
    expect(out.started).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('runs the steps in order, then writes the ready marker and reports ready', async () => {
    const calls: string[][] = [];
    const out = await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: true }, { run: goodRunner(calls), waitForRun: true });
    expect(out).toEqual({ started: true });
    expect(calls).toHaveLength(6);
    expect(existsSync(clipReadyFile())).toBe(true);
    expect(isClipReady()).toBe(true);
    const view = await clipSetupView({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(view.state).toBe('ready');
    expect(clipModelPath()).toContain(path.join('snap', CLIP_MODEL.repo.replace('/', '--')));
    expect(clipTokenizerPath()).toContain(path.join('snap', CLIP_TOKENIZER.repo.replace('/', '--')));
  });

  it('shows the step that is running, then Stop ends it, and a later yes carries on past the finished steps', async () => {
    const calls: string[][] = [];
    const slow: Runner = async (argv, onLine, signal) => {
      calls.push(argv);
      if (argv[1] === '-m' && argv[2] === 'venv') {
        mkdirSync(path.dirname(clipPythonPath()), { recursive: true });
        writeFileSync(clipPythonPath(), '');
      }
      if (argv.some((a) => a.includes('snapshot_download')) && argv.join(' ').includes(CLIP_MODEL.repo)) {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
        return signal.aborted ? 1 : 0;
      }
      if (argv.some((a) => a.includes('snapshot_download'))) {
        mkdirSync(path.join(root, 'snap', 'x'), { recursive: true });
        onLine(path.join(root, 'snap', 'x'), 'out');
      }
      return 0;
    };
    await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: true }, { run: slow });
    await vi.waitFor(() => expect(calls.length).toBe(5));
    const running = await clipSetupView({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(running.state).toBe('settingUp');
    expect(running.stepNumber).toBe(5);
    expect(running.steps).toBe(6);
    expect(running.step).toMatch(/Download/);
    // The download says how much has arrived, so a long one never looks stuck.
    expect(running.says).toMatch(/^Downloading the model: \d+\.\d of \d+\.\d GB$/);
    expect(await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: true }, { run: slow })).toEqual({ started: false });
    await stopClipSetup();
    const stopped = await clipSetupView({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(stopped.state).toBe('notSetUp');
    expect(stopped.says).toContain('stopped');
    expect(isClipReady()).toBe(false);
    calls.length = 0;
    await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: true }, { run: goodRunner(calls), waitForRun: true });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.join(' ')).toContain(CLIP_MODEL.repo);
    expect(calls[1]!.join(' ')).toContain(CLIP_TOKENIZER.repo);
    expect(isClipReady()).toBe(true);
  });

  it('keeps a plain failure with the step that failed, and writes no ready marker', async () => {
    const failing: Runner = async (argv) => (argv.includes('--no-deps') ? 1 : 0);
    const out = await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: true }, { run: failing, waitForRun: true });
    expect(out).toEqual({ started: true });
    const view = await clipSetupView({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(view.state).toBe('notSetUp');
    expect(view.says).toContain('could not be installed');
    expect(isClipReady()).toBe(false);
  });

  it('refuses a yes when the download size changed since the plan was read', async () => {
    const out = await startClipSetup({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, approved: true, approvedBytes: 1 }, { run: async () => 0 });
    expect(out.started).toBe(false);
    expect(out.why).toContain('changed');
  });
});

describe('the three routes', () => {
  it('GET answers the view with a 200 and nothing is installed', async () => {
    const res = await clipSetupGet({ python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'notSetUp', steps: 6, stepNumber: 0 });
    expect(existsSync(path.join(root, 'media', 'clip-runner', 'venv'))).toBe(false);
  });

  it('POST with yes starts it; without yes it does nothing; a refused start says why in a 409', async () => {
    const calls: string[][] = [];
    const runner: Runner = async (argv) => { calls.push(argv); return 0; };
    expect(await clipSetupStart({ yes: false }, { python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, run: runner })).toEqual({ status: 200, body: { started: false } });
    expect(calls).toHaveLength(0);
    const refused = await clipSetupStart({ yes: true, approvedBytes: 3 }, { python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, run: runner });
    expect(refused.status).toBe(409);
    const started = await clipSetupStart({ yes: true }, { python: PY, ...MAC, fetch: fakeFetch, freeBytes: roomy, run: runner, waitForRun: true });
    expect(started).toEqual({ status: 200, body: { started: true } });
  });

  it('POST with a bad body says so, and a Mac that cannot make clips is refused with the reason', async () => {
    expect((await clipSetupStart({ yes: 'please' }, { python: PY, ...MAC })).status).toBe(400);
    const res = await clipSetupStart({ yes: true }, { python: PY, platform: 'linux', arch: 'x64', totalMemoryBytes: 48 * GB, fetch: fakeFetch, freeBytes: roomy });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('Apple silicon');
  });

  it('stop answers 200 whether or not a set-up runs', async () => {
    expect(await clipSetupStop()).toEqual({ status: 200, body: { stopped: false } });
  });
});

describe('the gate for asking for a clip', () => {
  it('says why a clip cannot be asked for now, and reads no network', () => {
    expect(clipNotReadyReason({ platform: 'linux', arch: 'x64', totalMemoryBytes: 48 * GB })).toContain('Apple silicon');
    expect(clipNotReadyReason({ ...MAC })).toContain('not set up on this Mac yet');
  });
});
