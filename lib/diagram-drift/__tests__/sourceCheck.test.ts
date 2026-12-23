import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDiagramSources } from '@/lib/diagram-drift/sourceCheck';
import { makeFolder } from './fixtures';

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('checkDiagramSources (compile_diagram)', () => {
  it('accepts a source that names a file and a line inside it, including in a group', async () => {
    const root = makeFolder({ 'lib/auth/session.ts': 'a\nb\nc\n' });
    cleanup.push(root);
    const issues = await checkDiagramSources(
      'Auth [color: blue] {\n  Session [source: "lib/auth/session.ts:3"]\n}\nPlain [source: "lib/auth/session.ts"]',
      root,
    );
    expect(issues).toEqual([]);
  });

  it('reports a path that is not in the repository, and a line past the end', async () => {
    const root = makeFolder({ 'lib/a.ts': 'one\ntwo\n' });
    cleanup.push(root);
    const issues = await checkDiagramSources(
      'Ghost [source: "lib/made-up.ts:4"]\nShort [source: "lib/a.ts:9"]',
      root,
    );
    expect(issues.map((i) => i.line)).toEqual([1, 2]);
    expect(issues[0]!.message).toContain('is not a file in this repository');
    expect(issues[1]!.message).toContain('does not exist');
  });

  it('refuses paths that leave the repository and secret files', async () => {
    const root = makeFolder({ '.env': 'K=1\n', 'a.ts': 'x\n' });
    cleanup.push(root);
    const issues = await checkDiagramSources(
      'Up [source: "../a.ts"]\nSecret [source: ".env"]',
      root,
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]!.message).toContain('must be relative');
    expect(issues[1]!.message).toContain('secret');
    expect(path.isAbsolute(root)).toBe(true);
  });
});
