import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAgentArtifact } from '@/lib/code-space/agent/artifacts';
import { rebasePath } from '../inputCoercion';
import { ToolExecutor } from '../toolExecutor';
import type { CodeAgentContext } from '../tools/context';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('recovering from guessed paths and ids', () => {
  it('maps a guessed home path onto the project by its folder name', () => {
    const root = '/Users/me/bench/git-archaeology';
    expect(rebasePath('/home/user/git-archaeology/src/dates.mjs', root)).toBe('src/dates.mjs');
    expect(rebasePath('/home/user/git-archaeology', root)).toBe('.');
    expect(rebasePath('/repo/src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/etc/hosts', root)).toBe('/etc/hosts');
  });

  it('answers a missing folder with the project top level', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'list-recovery-'));
    writeFileSync(path.join(dir, 'package.json'), '{}');
    mkdirSync(path.join(dir, 'src'));
    const ctx = { root: dir, artifacts: new Map() } as unknown as CodeAgentContext;
    const result = await new ToolExecutor().execute({ id: 'l1', name: 'list_files', input: { path: 'root' } }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Directory not found: root');
    expect(result.content).toContain('package.json');
    expect(result.content).toContain('src/');
  });

  it('reads an artifact by its file-name id, including one an earlier run saved', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'artifact-recovery-'));
    const saved = await writeAgentArtifact({ projectRoot: dir, runId: 'run-old', kind: 'terminal_log', content: 'line one\nline two', summary: 'log' });
    const ctx = { root: dir, artifacts: new Map() } as unknown as CodeAgentContext;
    const executor = new ToolExecutor();
    const byFileName = await executor.execute(
      { id: 'a1', name: 'read_artifact', input: { artifactId: saved.artifactId.replace(/:/g, '-') } },
      ctx,
    );
    expect(byFileName.isError, byFileName.content).toBeFalsy();
    expect(byFileName.content).toContain('line two');
    const exact = await executor.execute({ id: 'a2', name: 'read_artifact', input: { artifactId: saved.artifactId } }, ctx);
    expect(exact.content).toContain('line one');
    const unknown = await executor.execute({ id: 'a3', name: 'read_artifact', input: { artifactId: 'artifact:nope:terminal_log:000' } }, ctx);
    expect(unknown.isError).toBe(true);
  });
});
