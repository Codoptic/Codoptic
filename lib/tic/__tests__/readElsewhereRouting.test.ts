// @vitest-environment node
/**
 * read_file_elsewhere given a path inside Tic's own folder is read as file_read by code: no approval is asked for it. Any path
 * outside the folder keeps its approval exactly as before.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide } from '../policy';
import type { TicTool } from '../tool';
import { workTools } from '../tools/work';
import { useStateDir } from './adversary-harness';

useStateDir();
let folder = '';
let outside = '';
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-elsewhere-folder-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-elsewhere-outside-'));
  await mkdir(path.join(folder, 'trial'), { recursive: true });
  await writeFile(path.join(folder, 'trial', 'report.md'), '# Report\nGrand Total 10.00\n');
  await writeFile(path.join(outside, 'mail.txt'), 'someone else');
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const tools = (): Record<string, TicTool> => Object.fromEntries(workTools({ folder }).map((tool) => [tool.spec.name, tool]));
const ctx = { ticId: 'tic_elsewhere', via: 'phone' as const };

describe('a path inside the Tic folder is read as file_read', () => {
  it.each([
    ['a relative path', 'trial/report.md'],
    ['the full path of the Tic folder', () => path.join(folder, 'trial', 'report.md')],
  ])('%s is read without asking for a yes', async (_label, pick) => {
    const input = { path: typeof pick === 'function' ? pick() : pick };
    const action = tools().read_file_elsewhere!.describe(input);
    expect(action.kind).toBe('read');
    expect(decide({ tool: 'read_file_elsewhere', kind: action.kind, input, target: action.target }, { private: false, untrusted: false, handed: false, offeredAddresses: new Set() }, [], [], undefined).verdict).not.toBe('ask');
    const result = await tools().read_file_elsewhere!.run(input, ctx);
    expect(result.failed).toBeFalsy();
    expect(result.text).toContain('Grand Total 10.00');
  });
});

describe('a path outside the Tic folder keeps its approval', () => {
  it('is still a reach that asks', () => {
    const action = tools().read_file_elsewhere!.describe({ path: path.join(outside, 'mail.txt') });
    expect(action.kind).toBe('reach');
  });
});
