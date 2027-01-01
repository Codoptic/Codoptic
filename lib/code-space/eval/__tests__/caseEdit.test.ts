import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveCase, listCases, updateCase, deleteCase, caseDir } from '../caseStore';

// C13: an example's expected result and checks can be corrected, and it can be deleted. The file keeps its name when its input is
// corrected, and only the named example is removed.
let root: string;
const item = 'skill:hello';
let id = '';

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'eval-edit-'));
  const saved = await saveCase(root, item, { input: 'Say hi to Sam', expected: 'Hi' }, 1);
  if (!saved.ok) throw new Error(saved.reason);
  id = saved.id;
  await saveCase(root, item, { input: 'Say hi to Ana', expected: 'Hi' }, 2);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('C13: examples are edited and deleted', () => {
  it('the expected result is corrected, and the file keeps its name', async () => {
    const before = readdirSync(caseDir(root, item)!).sort();
    const result = await updateCase(root, item, id, { expected: 'Hi Sam, nice to see you' });
    expect(result).toEqual({ ok: true });
    expect(readdirSync(caseDir(root, item)!).sort()).toEqual(before);
    const { cases } = await listCases(root, item);
    const edited = cases.find((c) => c.id === id)!;
    expect(edited.expected).toBe('Hi Sam, nice to see you');
    expect(edited.expectedFromRun).toBe(false);
  });

  it('the input can be corrected and the example keeps its id', async () => {
    expect(await updateCase(root, item, id, { input: 'Say hi to Sam Lee' })).toEqual({ ok: true });
    const edited = (await listCases(root, item)).cases.find((c) => c.id === id)!;
    expect(edited.input).toBe('Say hi to Sam Lee');
  });

  it('a check that is not allowed is refused and nothing is changed', async () => {
    const bad = await updateCase(root, item, id, { checks: [{ kind: 'fileExists', path: '../secret.txt' }] });
    expect(bad.ok).toBe(false);
    const still = (await listCases(root, item)).cases.find((c) => c.id === id)!;
    expect(still.checks).toEqual([]);
  });

  it('a valid check is kept', async () => {
    expect(await updateCase(root, item, id, { checks: [{ kind: 'contains', text: 'Sam' }] })).toEqual({ ok: true });
    expect((await listCases(root, item)).cases.find((c) => c.id === id)!.checks).toEqual([{ kind: 'contains', text: 'Sam' }]);
  });

  it('an unknown or unsafe id is not found', async () => {
    expect((await updateCase(root, item, 'not-an-id', { expected: 'x' })).ok).toBe(false);
    expect(await deleteCase(root, item, '../../etc')).toBe(false);
  });

  it('delete removes only the named example, and a second delete finds nothing', async () => {
    expect(await deleteCase(root, item, id)).toBe(true);
    const { cases } = await listCases(root, item);
    expect(cases.map((c) => c.input)).toEqual(['Say hi to Ana']);
    expect(await deleteCase(root, item, id)).toBe(false);
  });
});
