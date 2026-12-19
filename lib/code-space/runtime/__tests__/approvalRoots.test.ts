import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectRootForRun } from '../approvalRoots';

// Audit H2: a memory approval writes under the server's project root, never a root the model put in the call.

const data = {
  runs: [{ id: 'run-1', projectId: 'proj-1' }] as never[],
  projects: [{ id: 'proj-1', rootPath: '/Users/me/projects/app' }] as never[],
};

describe('projectRootForRun (audit H2)', () => {
  it('returns the project root of the run', () => {
    expect(projectRootForRun(data, 'run-1')).toBe('/Users/me/projects/app');
  });

  it('returns null for an unknown run, so nothing is written', () => {
    expect(projectRootForRun(data, 'run-missing')).toBeNull();
  });
});

describe('the memory approval route (audit H2)', () => {
  it('takes the memory root from the project record, not from the parked input', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'app/api/code-space/tool-calls/[toolCallId]/approve/route.ts'),
      'utf8',
    );
    expect(source).toContain('projectRootForRun(');
    expect(source).not.toContain('parked.input.root');
  });
});
