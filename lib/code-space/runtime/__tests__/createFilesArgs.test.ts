import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// Bench, G1 6f88086: 9 create_files calls failed with "requires a non-empty files array" because the argument arrived as a
// JSON string that did not parse. The model was told only that the array was missing, and sent the same string again.

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-createargs-'));
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function ctx(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-args', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

describe('create_files says what actually arrived', () => {
  it('names a string that is not valid JSON, so the model fixes the text instead of resending it', async () => {
    const broken = '[{"path":"a.mjs","content":"unfinished';
    const result = await new ToolExecutor().execute({ id: 'c1', name: 'create_files', input: { files: broken } }, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/non-empty "files" array/);
    expect(result.content).toMatch(/arrived as a string that is not valid JSON/);
  });

  it('keeps the short message when the array is simply missing', async () => {
    const result = await new ToolExecutor().execute({ id: 'c2', name: 'create_files', input: {} }, ctx());
    expect(result.content).toBe('create_files requires a non-empty "files" array of {path, content, reason}.');
  });
});
