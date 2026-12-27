import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { callsIn, knownCalls } from '../knownCalls';

it('finds calls with real values, whole, and no signatures', () => {
  const text = "measure(mode, part)\nfunction measure(mode = 'x') {}\nmeasure('PTE', '1', 'a (b', { max: f(2) })\nconst x = remeasure('no');\nscore.measure(\n  'TOEFL',\n  '2')\nmeasure('never ends";
  expect(callsIn(text, 'measure')).toEqual(["measure('PTE', '1', 'a (b', { max: f(2) })", "measure( 'TOEFL', '2')"]);
});

it('takes them from the documents and the project, and none from what the run wrote', async () => {
  const root = await mkdtemp(path.join(process.cwd(), '.tmp-known-'));
  try {
    await writeFile(path.join(root, 'app.js'), "measure('PTE', '2');\n");
    await writeFile(path.join(root, 'mine.test.js'), "measure('made up');\n");
    const input = { root, names: ['measure'], documents: [{ path: 'SPEC.md', text: "`measure('PTE', '1')` gives 3." }], projectFiles: ['app.js', 'mine.test.js'], written: new Set(['mine.test.js']) };
    const shown = await knownCalls(input);
    expect(shown.split('\n').slice(1)).toEqual(["measure('PTE', '1')", "measure('PTE', '2')"]);
    expect(await knownCalls({ ...input, names: ['other'] })).toBe('');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
