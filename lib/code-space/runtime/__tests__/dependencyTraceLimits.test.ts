import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { traceDependencyEdges } from '../dependencyTrace';

// Codoptic opened on a folder of 897,000 files read all of them for importers, kept the text, and the server ran out of memory.
describe('the search for importers in a very large folder', () => {
  let root = '';
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'trace-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  const write = async (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    return Object.keys(files);
  };

  it('finds the importer next to the file first, and says when it did not look at everything', async () => {
    const far = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`other/deep/er/f${i}.ts`, 'export {};']));
    const candidates = await write({ ...far, 'app/lib/a.ts': 'export const a = 1;', 'app/ui/b.ts': "import { a } from '../lib/a';" });
    const trace = await traceDependencyEdges({ root, candidates, selected: ['app/lib/a.ts'], limits: { files: 3, bytes: 1e6, ms: 5_000 } });
    expect(trace.edges).toEqual([{ from: 'app/ui/b.ts', to: 'app/lib/a.ts', reason: 'reverse_importer' }]);
    expect(trace.partial).toBe(true);
  });

  it('is complete for an ordinary project, and never reads files that cannot import', async () => {
    const candidates = await write({ 'a.ts': 'export const a = 1;', 'b.ts': "import { a } from './a';", 'notes.md': "import { a } from './a'" });
    const trace = await traceDependencyEdges({ root, candidates, selected: ['a.ts'] });
    expect(trace.partial).toBe(false);
    expect([...trace.files].sort()).toEqual(['a.ts', 'b.ts']);
  });

  it('stops at its reading budget', async () => {
    const candidates = await write(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.ts`, 'x'.repeat(1_000)])));
    expect((await traceDependencyEdges({ root, candidates, selected: ['f0.ts'], limits: { files: 1_000, bytes: 5_000, ms: 5_000 } })).partial).toBe(true);
  });
});
