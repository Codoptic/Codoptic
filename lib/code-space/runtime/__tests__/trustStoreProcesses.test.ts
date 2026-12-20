import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Two servers on one machine share ~/.codoptic/trust.json. The store was written by read, change, write, ordered only inside one
// process, so two processes granting trust at the same moment could each read the old file and the later write dropped the earlier
// record: a person's approval silently lost. Each worker below is a separate process.

const TSX = path.resolve('node_modules/tsx/dist/cli.mjs');
const WORKER = path.resolve('lib/code-space/runtime/__fixtures__/trustStoreWorker.ts');
let stateDir: string;
beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'trust-procs-'));
});
afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

function worker(prefix: string, count: number, startAt: number): Promise<{ failed: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TSX, WORKER, prefix, String(count), String(startAt)], {
      env: { ...process.env, CODOPTIC_TRUST_FILE: path.join(stateDir, 'trust.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(out) as { failed: number }) : reject(new Error(err.slice(0, 600)))));
  });
}

describe('two processes writing the trust store', () => {
  it('lose no record', async () => {
    const count = 40;
    const startAt = Date.now() + 2500;
    const results = await Promise.all([worker('/nonexistent/a', count, startAt), worker('/nonexistent/b', count, startAt)]);
    expect(results).toEqual([{ failed: 0 }, { failed: 0 }]);
    const store = JSON.parse(await readFile(path.join(stateDir, 'trust.json'), 'utf8')) as { hooks: Record<string, unknown> };
    expect(Object.keys(store.hooks)).toHaveLength(2 * count);
  }, 120_000);
});
