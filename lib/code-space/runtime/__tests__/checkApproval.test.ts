import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProjectChecks } from '../copyChecks';

// An approval is for the command as it resolves now: a package script whose text changes asks again.
let dir: string;
const testScript = (body: string) => ({ kind: 'test' as const, command: 'npm', args: ['test'], reason: 'test' });
const writePackage = (body: string) => writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: body } }));

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'check-approval-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('approval of a package script', () => {
  it('asks for a script that resolves to a risky command, and asks again when the script changes', async () => {
    await writePackage('rm -rf junk');
    const first = await runProjectChecks(dir, [], { root: dir, approved: [], commands: [testScript('')] }, 'tip-1');
    expect(first.status).toBe('needs_approval');
    const key = (first as { key: string }).key;
    expect(key).toMatch(/^npm test #[0-9a-f]{12}$/);

    // The script now says something else. The old approval does not carry over, so nothing runs.
    await writePackage('rm -rf other');
    const second = await runProjectChecks(dir, [], { root: dir, approved: [key], commands: [testScript('')] }, 'tip-2');
    expect(second.status).toBe('needs_approval');
    expect((second as { key: string }).key).not.toBe(key);
  });
});
