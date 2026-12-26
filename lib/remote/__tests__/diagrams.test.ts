import { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { drawDiagram, phoneDiagrams, ShareSchema, shareDiagrams } from '../diagrams';
import { diagramsFile, forgetDiagrams, updateRemote } from '../store';

const one = (id: string, dsl: string, createdAt = 1) => ({ id, name: id, createdAt, pages: [{ name: 'Diagram', dsl }] });
const on = (enabled: boolean) => updateRemote((remote) => { remote.enabled = enabled; });

describe('diagrams for the phone', () => {
  beforeAll(() => { process.env.CODOPTIC_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'codoptic-diagrams-')); });
  afterAll(() => { delete process.env.CODOPTIC_STATE_DIR; });

  it('keeps nothing while phone access is off, and forgets on request', async () => {
    expect(await shareDiagrams({ browser: 'browser-1', diagrams: [one('a', 'A > B')] })).toBe(false);
    expect(existsSync(diagramsFile())).toBe(false);
    await on(true);
    expect(await shareDiagrams({ browser: 'browser-1', diagrams: [one('a', 'A > B')] })).toBe(true);
    await forgetDiagrams();
    expect(await phoneDiagrams()).toEqual([]);
  });

  it('merges browsers, and an empty one clears only its own', async () => {
    await shareDiagrams({ browser: 'browser-1', diagrams: [one('a', 'A > B', 1), one('b', 'A > B', 2)] });
    await shareDiagrams({ browser: 'browser-2', diagrams: [one('b', 'A > C', 2), one('c', 'A > B', 3)] });
    expect((await phoneDiagrams()).map((item) => item.id)).toEqual(['c', 'b', 'a']);
    await shareDiagrams({ browser: 'browser-2', diagrams: [] });
    expect((await phoneDiagrams()).map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('draws one with its text made safe, and says why when it cannot', async () => {
    await shareDiagrams({ browser: 'browser-1', diagrams: [one('a', 'Web [icon: globe]\nServer [icon: server]\nWeb > Server: calls <script>'), one('empty', ''), one('big', Array.from({ length: 600 }, (_, i) => `N${i} [icon: server]`).join('\n'))] });
    const picture = await drawDiagram('a', 0);
    expect(picture).toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
    expect('svg' in picture && picture.svg.includes('<svg') && picture.svg.includes('&lt;script') && !picture.svg.includes('<script')).toBe(true);
    for (const id of ['empty', 'big', 'gone']) expect(await drawDiagram(id, 0)).toHaveProperty('problem');
    expect(await drawDiagram('a', 5)).toHaveProperty('problem');
  });

  it('refuses a list that is not one', () => {
    expect(ShareSchema.safeParse({ browser: '../x', diagrams: [] }).success).toBe(false);
    expect(ShareSchema.safeParse({ browser: 'browser-1', diagrams: [{ ...one('a', ''), pages: [] }] }).success).toBe(false);
  });
});
