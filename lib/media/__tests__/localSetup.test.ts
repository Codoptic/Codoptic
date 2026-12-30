/** Set up on this Mac for Z-Image Turbo: what it does is shown first, nothing runs without a yes, and every step is a fake here. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLocalPlan, localSetupView, startLocalSetup, resetLocalSetupForTests, ZIMAGE_TURBO } from '../localSetup';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'media-setup-'));
  process.env.CODOPTIC_STATE_DIR = root;
  resetLocalSetupForTests();
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const PYTHON = { command: 'python3.12', version: '3.12.4' };

describe('the plan shown before a yes', () => {
  it('names the model, its licence, the runtime and the download size as an estimate', () => {
    const view = localSetupView({ python: PYTHON });
    expect(view.model).toMatchObject({ id: ZIMAGE_TURBO.id, licence: 'Apache-2.0', runtimeLicence: 'MIT' });
    expect(view.downloadSize).toContain('about 12 GB');
    expect(view.downloadSize).toContain('estimate');
    expect(view.steps.map((step) => step.id)).toEqual(['venv', 'pip', 'install', 'weights']);
  });

  it('puts the environment under Codoptic\'s own media folder', () => {
    const plan = buildLocalPlan({ python: PYTHON });
    expect(plan.venv.startsWith(path.join(root, 'media'))).toBe(true);
  });
});

describe('nothing runs without a yes', () => {
  it('refuses to start without approval, and runs no command', async () => {
    const run = vi.fn(async () => 0);
    const result = await startLocalSetup({ python: PYTHON, approved: false }, { run });
    expect(result.started).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the steps in order once approved, then marks the runner set up', async () => {
    const calls: string[] = [];
    const run = vi.fn(async (argv: string[]) => {
      calls.push(argv.join(' '));
      // The fake environment step leaves the Python file where the real one would be.
      if (argv[1] === '-m' && argv[2] === 'venv') {
        mkdirSync(path.join(argv[3]!, 'bin'), { recursive: true });
        writeFileSync(path.join(argv[3]!, 'bin', 'python'), '');
      }
      return 0;
    });
    const result = await startLocalSetup({ python: PYTHON, approved: true }, { run, waitForRun: true });
    expect(result.started).toBe(true);
    expect(calls.length).toBe(4);
    expect(calls[2]).toContain('-m pip install mflux');
    expect(calls[3]).toContain('snapshot_download');
    expect(localSetupView({ python: PYTHON }).setUp).toBe(true);
  });

  it('says in words which step failed, and does not mark it set up', async () => {
    const run = vi.fn(async (argv: string[]) => (argv.includes('mflux') ? 1 : 0));
    const result = await startLocalSetup({ python: PYTHON, approved: true }, { run, waitForRun: true });
    expect(result.started).toBe(true);
    const view = localSetupView({ python: PYTHON });
    expect(view.status).toBe('failed');
    expect(view.error).toContain('mflux could not be installed');
    expect(view.setUp).toBe(false);
  });

  it('does not start a second run while one is going', async () => {
    let release: () => void = () => undefined;
    const run = vi.fn(() => new Promise<number>((resolve) => { release = () => resolve(0); }));
    const first = await startLocalSetup({ python: PYTHON, approved: true }, { run });
    const second = await startLocalSetup({ python: PYTHON, approved: true }, { run });
    expect(first.started).toBe(true);
    expect(second.started).toBe(false);
    release();
  });
});
