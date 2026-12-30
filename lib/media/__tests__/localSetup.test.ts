// @vitest-environment node
/** Set up on this Mac for Z-Image Turbo: the plan is read first (size from Hugging Face, free space, versions), one yes runs it, Stop stops it, and every step here is a fake. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLocalPlan, downloadedBytes, hfCacheDirOf, localSetupView, MFLUX_VERSION, planProblem, repoSizeBytes, resetLocalSetupForTests, startLocalSetup, stopLocalSetup, ZIMAGE_TURBO,
} from '../localSetup';

const GB = 1024 ** 3;
let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'media-setup-'));
  process.env.CODOPTIC_STATE_DIR = root;
  process.env.HF_HOME = path.join(root, 'hf');
  resetLocalSetupForTests();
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
    const view = await localSetupView({ python: PY312, fetch: treeFetch as unknown as typeof fetch, freeBytes: roomy });
    expect(MFLUX_VERSION).toBe('0.25.0');
    expect(view.steps.find((s) => s.id === 'install')!.argv.join(' ')).toContain('mflux==0.25.0');
    expect(view.model).toMatchObject({ repo: 'Tongyi-MAI/Z-Image-Turbo', licence: 'Apache-2.0', runtimeLicence: 'MIT' });
    expect(view.sizeBytes).toBe(12 * GB);
    expect(view.enoughSpace).toBe(true);
    expect(String(treeFetch.mock.calls[0]?.[0])).toContain('/api/models/Tongyi-MAI/Z-Image-Turbo/tree/main');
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
    const run = vi.fn(async (argv: string[]) => {
      calls.push(argv.join(' '));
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
    const run = vi.fn((argv: string[], _onLine: (l: string) => void, signal: AbortSignal) => {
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
