/** Where the check writes its probes: beside the project's tests, never among what those tests read. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findBench } from '../testBench';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-bench-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const LONG = `// ${'x'.repeat(300)}\n`;
async function folderFor(files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  }
  const bench = await findBench(root, { projectFiles: Object.keys(files), changed: ['index.js'], written: new Set(['index.js']) });
  return bench?.folder;
}
const base = { 'index.js': 'module.exports = {};\n', 'package.json': '{"scripts":{"test":"node --test"}}' };

describe('the folder of the probes', () => {
  it('is the tests folder when all that is in it is a built page copied there as a fixture', async () => {
    expect(await folderFor({ ...base, 'tests/fixtures/no-dist/assets/index-DBAE3A.js': LONG })).toBe('tests');
  });

  it('is the folder of the real tests, whatever a fixture beside them is called', async () => {
    expect(await folderFor({ ...base, 'test/api.test.js': LONG, 'test/__fixtures__/index.js': LONG })).toBe('test');
  });
});
