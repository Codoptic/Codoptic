import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDrift } from '../checkDrift';
import { declarationLine, settleSources } from '../drawnLines';

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'drawn-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const ROUTE = ["import { z } from 'zod';", '', '/** Starts a run. */', 'export async function POST(req: Request) {', '  return null;', '}', ''].join('\n');

describe('settleSources', () => {
  it('moves a source from an import to the code it means, and leaves a good line alone', async () => {
    await writeFile(path.join(root, 'route.ts'), ROUTE);
    const { dsl, lines } = await settleSources('Start a run [source: "route.ts:1"]\nStore [source: "route.ts:4"]\nStart a run > Store: saves', root);
    expect(dsl).toContain('Start a run [source: "route.ts:4"]');
    expect(Object.keys(lines)).toEqual(['route.ts:4']);
  });
  it('drops the line when the file declares nothing after it, and never keeps the text itself', async () => {
    await writeFile(path.join(root, 'notes.py'), '# only a comment\n');
    const { dsl, lines } = await settleSources('Notes [source: "notes.py:1"]', root);
    expect(dsl).toContain('[source: notes.py]');
    expect(lines).toEqual({});
    expect(declarationLine(['import os', 'def main():', '    pass'], 1)).toBe(2);
  });
});

describe('a diagram drawn from work that is not committed', () => {
  it('has not drifted right after it is drawn, and follows a line that moved', async () => {
    await writeFile(path.join(root, 'route.ts'), ROUTE);
    const settled = await settleSources('Launcher [source: "route.ts:4"]', root);
    expect((await checkDrift({ root, dsl: settled.dsl })).lines).toHaveLength(1);
    expect(await checkDrift({ root, dsl: settled.dsl, lines: settled.lines })).toMatchObject({ checked: 1, unchanged: 1, lines: [], updates: [] });
    await writeFile(path.join(root, 'route.ts'), `// new\n// lines\n${ROUTE}`);
    expect(await checkDrift({ root, dsl: settled.dsl, lines: settled.lines })).toMatchObject({ unchanged: 0, updates: [{ kind: 'set-source', source: 'route.ts:6' }] });
  });
});
