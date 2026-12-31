// @vitest-environment node
/** Set up on this Mac for Z-Image Turbo: the plan is read first (size from Hugging Face, free space, versions), one yes runs it, Stop stops it, and every step here is a fake. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLocalPlan, clearSizeCacheForTests, downloadedBytes, hfCacheDirOf, localSetupView, MFLUX_VERSION, modelFolder, planProblem, repoSizeBytes, resetLocalSetupForTests, startLocalSetup, stopLocalSetup, variantFor, ZIMAGE_VARIANTS,
} from '../localSetup';

const GB = 1e9;
let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'media-setup-'));
  process.env.CODOPTIC_STATE_DIR = root;
  process.env.HF_HOME = path.join(root, 'hf');
  resetLocalSetupForTests();
  clearSizeCacheForTests();
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  delete process.env.HF_HOME;
  rmSync(root, { recursive: true, force: true });
});

const PY312 = { command: 'python3.12', version: '3.12.4' };
const PY39 = { command: 'python3', version: '3.9.6' };
const TREE = [{ path: 'a.safetensors', size: 10 * GB, type: 'file' }, { path: 'b.bin', size: 2 * GB, type: 'file' }, { path: 'dir', type: 'directory' }];
const treeFetch = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify(TREE), { status: 200 }));
const roomy = async () => 500 * GB;

describe('the plan shown before a yes', () => {
  it('pins mflux, names the model and its licences, and computes the size from Hugging Face', async () => {
    // The memory is given, not read: a Mac with 16 GB or less gets the q4 conversion, so this checks q8 on any computer.
    const view = await localSetupView({ python: PY312, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy, totalMemoryBytes: 64 * GB });
    expect(MFLUX_VERSION).toBe('0.25.0');
    expect(view.steps.find((s) => s.id === 'install')!.argv.join(' ')).toContain('mflux==0.25.0');
    expect(view.model).toMatchObject({ upstream: 'Tongyi-MAI/Z-Image-Turbo', licence: 'Apache-2.0', runtimeLicence: 'MIT' });
    expect(view.variant.repo).toBe('mflux-community/z-image-turbo-mflux-q8');
    expect(view.variant.revision).toBe('4ccff28917346aa9daae49cd3c477cf5260a242c');
    expect(view.sizeBytes).toBe(12 * GB);
    expect(view.enoughSpace).toBe(true);
    expect(String(treeFetch.mock.calls[0]?.[0])).toContain('/api/models/mflux-community/z-image-turbo-mflux-q8/tree/main');
  });

  it('refuses to start when free space is too small, and says how much is needed', async () => {
    const view = await localSetupView({ python: PY312, fetch: treeFetch as unknown as typeof fetch, freeBytes: async () => 5 * GB });
    expect(view.enoughSpace).toBe(false);
    expect(planProblem(view)).toContain('needs about');
  });

  it('says the size is unknown, and does not allow a yes, when Hugging Face cannot be read', async () => {
    const failing = vi.fn(async (..._args: unknown[]) => new Response('no', { status: 503 }));
    const view = await localSetupView({ python: PY312, fetch: failing as unknown as typeof fetch, freeBytes: roomy });
    expect(view.sizeBytes).toBeNull();
    expect(planProblem(view)).toContain('could not read');
  });

  it('refuses Python older than 3.11, with the install words', async () => {
    const view = await localSetupView({ python: PY39, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy });
    expect(planProblem(view)).toContain('Python 3.11 or newer');
  });

  it('puts the environment under Codoptic\'s own media folder', () => {
    expect(buildLocalPlan({ python: PY312 }).venv.startsWith(path.join(root, 'media'))).toBe(true);
  });
});

describe('nothing runs without a yes', () => {
  it('refuses to start without approval, and runs no command', async () => {
    const run = vi.fn(async () => 0);
    const result = await startLocalSetup({ python: PY312, approved: false }, { run });
    expect(result.started).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a yes given for a different size than the one now computed', async () => {
    const run = vi.fn(async () => 0);
    const result = await startLocalSetup({ python: PY312, approved: true, approvedBytes: 3 * GB, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy }, { run });
    expect(result).toEqual({ started: false, why: expect.stringContaining('size has changed') });
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the steps in order once approved, then marks the runner set up', async () => {
    const calls: string[] = [];
    const snapshot = path.join(root, 'snapshot');
    mkdirSync(snapshot, { recursive: true });
    const run = vi.fn(async (argv: string[], onLine: (line: string, from: 'out' | 'err') => void) => {
      calls.push(argv.join(' '));
      if (argv.some((a) => a.includes('snapshot_download'))) onLine(snapshot, 'out');
      if (argv[1] === '-m' && argv[2] === 'venv') {
        mkdirSync(path.join(argv[3]!, 'bin'), { recursive: true });
        writeFileSync(path.join(argv[3]!, 'bin', 'python'), '');
      }
      return 0;
    });
    const result = await startLocalSetup({ python: PY312, approved: true, approvedBytes: 12 * GB, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy }, { run, waitForRun: true });
    expect(result.started).toBe(true);
    expect(calls).toHaveLength(4);
    expect(calls[2]).toContain('-m pip install mflux==0.25.0');
    expect(calls[3]).toContain('snapshot_download');
    expect((await localSetupView({ python: PY312, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy })).setUp).toBe(true);
    expect(modelFolder()).toBe(snapshot);
  });

  it('chooses the 4-bit variant on a Mac with 16 GB or less, and the 8-bit one above', () => {
    expect(variantFor(16 * 1024 ** 3).repo).toBe(ZIMAGE_VARIANTS.q4.repo);
    expect(variantFor(32 * 1024 ** 3).repo).toBe(ZIMAGE_VARIANTS.q8.repo);
  });

  it('passes the pinned repo and commit to the download step as arguments, never inside the code text', () => {
    const step = buildLocalPlan({ python: PY312 }, ZIMAGE_VARIANTS.q8).steps.find((s) => s.id === 'weights')!;
    expect(step.argv).toEqual(expect.arrayContaining(['mflux-community/z-image-turbo-mflux-q8', '4ccff28917346aa9daae49cd3c477cf5260a242c']));
    expect(step.argv[2]).not.toContain('mflux-community');
  });

  it('says in words which step failed, and does not mark it set up', async () => {
    const run = vi.fn(async (argv: string[]) => (argv.includes('mflux==0.25.0') ? 1 : 0));
    await startLocalSetup({ python: PY312, approved: true, approvedBytes: 12 * GB, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy }, { run, waitForRun: true });
    const view = await localSetupView({ python: PY312, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy });
    expect(view.status).toBe('failed');
    expect(view.error).toContain('mflux could not be installed');
    expect(view.setUp).toBe(false);
  });

  it('does not start a second run while one is going', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn(() => new Promise<number>((resolve) => { release = () => resolve(0); }));
    const opts = { python: PY312, approved: true, approvedBytes: 12 * GB, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy };
    const first = await startLocalSetup(opts, { run });
    const second = await startLocalSetup(opts, { run });
    expect(first.started).toBe(true);
    expect(second.started).toBe(false);
    release();
  });
});

describe('progress and Stop', () => {
  it('reads the download progress from the Hugging Face cache, file by file', () => {
    const dir = hfCacheDirOf('Tongyi-MAI/Z-Image-Turbo');
    mkdirSync(path.join(dir, 'blobs'), { recursive: true });
    writeFileSync(path.join(dir, 'blobs', 'one'), Buffer.alloc(1024));
    writeFileSync(path.join(dir, 'blobs', 'two.incomplete'), Buffer.alloc(2048));
    expect(downloadedBytes('Tongyi-MAI/Z-Image-Turbo')).toBe(3072);
  });

  it('Stop ends the step that is running, and a second yes carries on past the finished steps', async () => {
    const killed: string[] = [];
    const run = vi.fn((argv: string[], _onLine: (line: string, from: 'out' | 'err') => void, signal: AbortSignal) => {
      if (argv.some((a) => a.includes('snapshot_download'))) {
        return new Promise<number>((resolve) => {
          signal.addEventListener('abort', () => { killed.push('weights'); resolve(130); });
        });
      }
      if (argv[1] === '-m' && argv[2] === 'venv') {
        mkdirSync(path.join(argv[3]!, 'bin'), { recursive: true });
        writeFileSync(path.join(argv[3]!, 'bin', 'python'), '');
      }
      return Promise.resolve(0);
    });
    const opts = { python: PY312, approved: true, approvedBytes: 12 * GB, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy };
    await startLocalSetup(opts, { run, waitForRun: false });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4));
    await stopLocalSetup();
    expect(killed).toEqual(['weights']);
    expect((await localSetupView({ python: PY312, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy })).status).toBe('stopped');
    const again = vi.fn(async (..._args: unknown[]) => 0);
    await startLocalSetup(opts, { run: again, waitForRun: true });
    // Only the step that did not finish runs again: the weights.
    expect(again).toHaveBeenCalledTimes(1);
    expect(String((again.mock.calls[0] as unknown[] | undefined)?.[0])).toContain('snapshot_download');
  });
});

describe('the size', () => {
  it('adds the files of the repository and ignores folders', async () => {
    expect(await repoSizeBytes('Tongyi-MAI/Z-Image-Turbo', treeFetch as unknown as typeof fetch)).toBe(12 * GB);
  });
});

describe('what the set up page reads and counts', () => {
  it('reads the size from Hugging Face once an hour, not on every ask', async () => {
    const fetcher = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify(TREE), { status: 200 }));
    await repoSizeBytes('mflux-community/z-image-turbo-mflux-q8', fetcher as unknown as typeof fetch, 1_000);
    await repoSizeBytes('mflux-community/z-image-turbo-mflux-q8', fetcher as unknown as typeof fetch, 1_000 + 30 * 60_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await repoSizeBytes('mflux-community/z-image-turbo-mflux-q8', fetcher as unknown as typeof fetch, 1_000 + 61 * 60_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('counts the blobs once, and not the snapshot links that point at them', () => {
    const dir = hfCacheDirOf('mflux-community/z-image-turbo-mflux-q8');
    mkdirSync(path.join(dir, 'blobs'), { recursive: true });
    mkdirSync(path.join(dir, 'snapshots', 'abc'), { recursive: true });
    writeFileSync(path.join(dir, 'blobs', 'one'), Buffer.alloc(1000));
    writeFileSync(path.join(dir, 'snapshots', 'abc', 'model.safetensors'), Buffer.alloc(1000));
    expect(downloadedBytes('mflux-community/z-image-turbo-mflux-q8')).toBe(1000);
  });
});

describe('one picture program for the whole app', () => {
  it('keeps the runner in the shared process state, so a second copy of the module cannot start a second program', async () => {
    const { localRunner } = await import('../localSetup');
    const first = localRunner();
    expect(localRunner()).toBe(first);
    const shared = (globalThis as Record<symbol, Map<string, unknown>>)[Symbol.for('codoptic.processShared')];
    expect(shared?.get('media.localRunner')).toBe(first);
  });
});


describe('a set-up step whose program is missing', () => {
  it('ends with a failure code and no crash, so the set up says which step failed', async () => {
    const { runStep } = await import('../localSetup');
    const code = await runStep(['/nonexistent-codoptic/bin/python', '-m', 'venv'], () => undefined, new AbortController().signal);
    expect(code).toBe(127);
  });
});
