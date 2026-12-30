import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SubagentResult, SubagentSpawnRequest } from '../../subagentRunner';
import { runWorkflow, type WorkflowHelperRunner } from '../workflowEngine';
import { parseWorkflow, type Workflow } from '../workflowFormat';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
}

function workflowOf(text: string): Workflow {
  const parsed = parseWorkflow(text);
  if (!parsed.ok) throw new Error(`fixture does not parse: ${JSON.stringify(parsed.errors)}`);
  return parsed.workflow;
}

let repo: string;
let runsDir: string;

/** Makes a branch with the given files changed, and returns to main. */
function branchWith(name: string, files: Record<string, string>): string {
  git(repo, ['checkout', '-q', 'main']);
  git(repo, ['checkout', '-q', '-b', name]);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', name]);
  git(repo, ['checkout', '-q', 'main']);
  return name;
}

/** A fake helper runner: a writing step answers with the branch the test gives it; a step with a base reports what that base holds. */
function runnerWith(branches: Record<string, string>, seen: Record<string, Record<string, string | null>>, files: string[]) {
  const runner: WorkflowHelperRunner = {
    async spawn(request: SubagentSpawnRequest): Promise<SubagentResult> {
      const step = /Workflow step "([a-z-]+)"/.exec(request.task)?.[1] ?? '?';
      if (request.baseBranch) {
        const view: Record<string, string | null> = {};
        for (const file of files) {
          try {
            view[file] = git(repo, ['show', `${request.baseBranch}:${file}`]);
          } catch {
            view[file] = null;
          }
        }
        seen[step] = view;
      }
      if (request.role === 'critic') return { role: 'critic', success: true, summary: 'PASS: fine.', toolCalls: 0 };
      return { role: request.role, success: true, summary: `Changed for ${step}.`, toolCalls: 1, ...(branches[step] ? { branch: branches[step], changedFiles: [] } : {}) };
    },
  };
  return runner;
}

beforeEach(async () => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'engine-base-'));
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'engine-base-runs-'));
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, 'shared.txt'), 'start\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'start']);
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(runsDir, { recursive: true, force: true });
});

const HEAD = `---
name: base
description: A test workflow
inputs: target
---
`;

describe('a step that needs several writing steps', () => {
  it('starts from both parallel writers', async () => {
    const a = branchWith('helper-a', { 'src/a.ts': 'a\n' });
    const b = branchWith('helper-b', { 'src/b.ts': 'b\n' });
    const seen: Record<string, Record<string, string | null>> = {};
    const workflow = workflowOf(`${HEAD}
## one
- mode: write
- files: src/a.ts
Change a.

## two
- mode: write
- files: src/b.ts
Change b.

## look
- needs: one, two
Read both.
`);
    await runWorkflow({ workflow, inputs: { target: 'x' }, runner: runnerWith({ one: a, two: b }, seen, ['src/a.ts', 'src/b.ts']), runsDir, maxParallel: 4, projectRoot: repo });
    expect(seen.look).toEqual({ 'src/a.ts': 'a', 'src/b.ts': 'b' });
  });

  it('keeps both writers when a chain runs through a read step', async () => {
    const a = branchWith('helper-a', { 'src/a.ts': 'a\n' });
    const b = branchWith('helper-b', { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' });
    const seen: Record<string, Record<string, string | null>> = {};
    const workflow = workflowOf(`${HEAD}
## write-a
- mode: write
- files: src/a.ts
Change a.

## read
- needs: write-a
Read a.

## write-b
- mode: write
- files: src/b.ts
- needs: read
Change b.
`);
    await runWorkflow({ workflow, inputs: { target: 'x' }, runner: runnerWith({ 'write-a': a, 'write-b': b }, seen, ['src/a.ts', 'src/b.ts']), runsDir, maxParallel: 4, projectRoot: repo });
    expect(seen['write-b']).toEqual({ 'src/a.ts': 'a', 'src/b.ts': null });
  });

  it('fails the step with the files and both steps named, when their work conflicts', async () => {
    const x = branchWith('helper-x', { 'shared.txt': 'x\n' });
    const y = branchWith('helper-y', { 'shared.txt': 'y\n' });
    const seen: Record<string, Record<string, string | null>> = {};
    const workflow = workflowOf(`${HEAD}
## edit-x
- mode: write
- files: left.txt
Change x.

## edit-y
- mode: write
- files: right.txt
Change y.

## look
- needs: edit-x, edit-y
Read both.
`);
    const ran = await runWorkflow({ workflow, inputs: { target: 'x' }, runner: runnerWith({ 'edit-x': x, 'edit-y': y }, seen, ['shared.txt']), runsDir, maxParallel: 4, projectRoot: repo });
    const look = ran.nodes.find((node) => node.node === 'look')!;
    expect(look.state).toBe('failed');
    expect(look.detail).toMatch(/edit-x/);
    expect(look.detail).toMatch(/edit-y/);
    expect(look.detail).toMatch(/shared\.txt/);
    expect(git(repo, ['branch', '--list', 'codoptic/base-*'])).toBe('');
  });
});
