import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { projectStateDir, projectStatePath } from '../projectStateDir';

const saved = process.env.CODOPTIC_STATE_DIR;
afterEach(() => {
  process.env.CODOPTIC_STATE_DIR = saved;
});

describe('projectStateDir', () => {
  it('gives each project its own stable folder outside the project', () => {
    process.env.CODOPTIC_STATE_DIR = '/state';
    const a = projectStateDir('/Users/me/code/app');
    expect(a).toBe(projectStateDir('/Users/me/code/app/'));
    expect(a.startsWith(`${path.sep}state${path.sep}`)).toBe(true);
    expect(a).toMatch(/Users-me-code-app-[0-9a-f]{10}$/);
    expect(projectStateDir('/Users/me/code/app2')).not.toBe(a);
    expect(projectStatePath('/Users/me/code/app', 'runs', 'r1')).toBe(path.join(a, 'runs', 'r1'));
  });
});
