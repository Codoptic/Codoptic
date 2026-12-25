import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { noteSent, readSent, recorded } from '../sentLog';

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'sent-')); vi.stubEnv('CODOPTIC_STATE_DIR', dir); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

it('writes down what the server said, newest first, and still throws a failure', async () => {
  expect(await readSent()).toEqual([]);
  await recorded('email', 'May the agent do this? (demo) [Codoptic AAAA-BBBB-CCCC-DDDD]', async () => 'Accepted by smtp.test: 250 OK');
  await expect(recorded('ntfy', 'Codoptic', async () => { throw new Error('The ntfy server answered 500.'); })).rejects.toThrow('500');
  expect(JSON.stringify(await readSent())).not.toContain('AAAA-');
  expect(await readSent()).toMatchObject([{ by: 'ntfy', ok: false, answer: 'The ntfy server answered 500.' }, { by: 'email', ok: true, answer: 'Accepted by smtp.test: 250 OK' }]);
});

it('keeps the last twenty and no secrets, also when many go at once', async () => {
  await Promise.all(Array.from({ length: 25 }, (_, i) => noteSent({ by: 'email', what: `m${i} Bearer sk-abcdefghijklmnopqrstuvwxyz123456`, ok: true, answer: '' })));
  const kept = await readSent();
  expect(kept).toHaveLength(20);
  expect(kept[0]!.what).toContain('m24');
  expect(JSON.stringify(kept)).not.toContain('sk-abcdef');
});
