import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryManager, PROJECT_MEMORY_DIR, projectOwnText } from '../memoryManager';

// Round six W2.5 fix: the project's own location, other people's code and build output are never evidence of what a run is about.

let dir: string;
let root: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-recall-project-'));
  root = path.join(dir, 'shopfront');
  await mkdir(path.join(root, PROJECT_MEMORY_DIR), { recursive: true });
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'style.md'), '# Writing style\nshopfront copy uses Australian English and short sentences.\n');
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'deploy.md'), '# Deploys\nThe projects are deployed from main on Fridays. Keep downloads under 5 MB.\n');
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'billing.md'), '# Billing rounding\nlib/billing/invoice.ts rounds half to even. Never change roundTotal.\n');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const found = async (text: string) => (await new MemoryManager().recallNew(root, text, new Set())).map((entry) => entry.path);
const cartStack = (location: string) =>
  `FAIL lib/cart/total.test.ts > adds tax\nAssertionError: expected 10 to be 11\n    at ${location}/lib/cart/total.ts:14:9\n    at file://${location}/node_modules/vitest/dist/chunks/runner.js:155:11\n    at node:internal/process/task_queues:95:5`;

describe('a lookup ignores the project location and other people\'s code', () => {
  it('finds nothing for a cart error with an ordinary stack, whatever form the root takes', async () => {
    expect(await found(cartStack(root))).toEqual([]);
    expect(await found(cartStack(path.resolve(root)))).toEqual([]);
  });

  it('finds billing for the billing error, and not the memories the project location would bring', async () => {
    expect(await found(`FAIL lib/billing/invoice.test.ts\nAssertionError: expected 2 to be 3\n    at ${root}/lib/billing/invoice.ts:3:4`)).toEqual(['memories/billing.md']);
  });

  it('finds nothing for a moved path inside the project, or an absolute path to it', async () => {
    expect(await found('lib/search/index.ts')).toEqual([]);
    expect(await found(`${root}/lib/search/index.ts`)).toEqual([]);
  });

  it('keeps the useful project path that comes after the stack\'s node_modules lines', async () => {
    const text = `Error: boom\n    at file://${root}/node_modules/vitest/dist/runner.js:1:1\n    at node:internal/x:1:1\n    at ${root}/lib/billing/invoice.ts:3:4`;
    expect(await found(text)).toEqual(['memories/billing.md']);
  });

  it('never counts the project\'s own folder name as evidence', () => {
    expect(projectOwnText('shopfront copy uses Australian English', root).toLowerCase()).not.toContain('shopfront');
  });
});
