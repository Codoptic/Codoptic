import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../toolExecutor';
import type { CodeAgentContext } from '../tools/context';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function project(scripts: Record<string, string>): Promise<string> {
  const root = path.join(process.cwd(), `.tmp-readlints-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  dirs.push(root);
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'fx', scripts }));
  return root;
}

function context(root: string, output: string, ledgerFiles: string[] = []) {
  const run = vi.fn(async (command: { command: string; args: string[] }) => ({
    command: `${command.command} ${command.args.join(' ')}`,
    status: 'failed' as const,
    output,
    durationMs: 1,
  }));
  const emit = vi.fn();
  const ctx = { root, ledger: new Map(ledgerFiles.map((file) => [file, {}])), terminal: { run }, emit, autonomy: 'full_access_local', runId: 'r1' } as unknown as CodeAgentContext;
  return { ctx, run, emit };
}

describe('read_lints', () => {
  it('runs the project lint and typecheck itself and returns only the diagnostics for the files asked about', async () => {
    const root = await project({ lint: 'eslint .', typecheck: 'tsc --noEmit' });
    const { ctx, run, emit } = context(root, "src/a.ts(3,5): error TS2322: bad type\nsrc/other.ts(1,1): error TS1000: elsewhere");
    const result = await new ToolExecutor().execute({ id: 'l1', name: 'read_lints', input: { files: ['src/a.ts'] } }, ctx);
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.content).toContain('src/a.ts:3:5 error bad type [TS2322]');
    expect(result.content).not.toContain('other.ts');
    expect(result.content).toMatch(/Ran: .*run (typecheck|lint)/);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'lint_errors', filePath: 'src/a.ts' }));
  });

  it('says so when the project has no lint or typecheck script, and does not pretend it was clean', async () => {
    const root = await project({ test: 'node --test' });
    const { ctx, run } = context(root, '');
    const result = await new ToolExecutor().execute({ id: 'l2', name: 'read_lints', input: {} }, ctx);
    expect(run).not.toHaveBeenCalled();
    expect(result.content).toContain('No lint or typecheck command was found');
  });

  it('parses output the model supplies without running anything', async () => {
    const root = await project({ lint: 'eslint .' });
    const { ctx, run } = context(root, '');
    const result = await new ToolExecutor().execute({ id: 'l3', name: 'read_lints', input: { output: 'src/x.ts:2:4: warning Unused', files: ['src/x.ts'] } }, ctx);
    expect(run).not.toHaveBeenCalled();
    expect(result.content).toContain('src/x.ts:2:4 warning Unused');
  });
});
