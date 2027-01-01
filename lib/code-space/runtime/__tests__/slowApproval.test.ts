import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodeAgentContext } from '../tools/context';
import { PermissionManager } from '../permissionManager';
import { isAwaitingAnswer, resetPendingApprovals, resolveApproval } from '../pendingToolApproval';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// A person may take minutes to read an edit before approving it. The tool's 60 s limit used to run meanwhile: the edit was
// cancelled under its open card, and Approve then did nothing while the answer said the run had gone on (found 1 Jan 2027).

const LIMIT_MS = 120;
let root = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(process.cwd(), '.tmp-slow-approval-')));
  writeFileSync(path.join(root, 'note.txt'), 'one\n', 'utf8');
});
afterEach(() => {
  resetPendingApprovals();
  rmSync(root, { recursive: true, force: true });
});

const context = () =>
  ({
    runId: 'slow-approval', projectId: 'p', sessionId: '', root, mode: 'code', task: 'change the note', autonomy: 'approval_required', approvalTimeoutMs: 0,
    ledger: new Map(), changedFiles: new Set(), readHashes: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: new Set(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(),
    terminal: new TerminalRunner(), emit: async () => undefined, emitRuntime: async () => undefined,
  }) as unknown as CodeAgentContext;

/** The real tools, with the edit tools' limit made short enough to pass in a test. */
function executor() {
  const registry = createDefaultToolRegistry();
  for (const name of ['edit_file', 'create_files', 'create_directory']) registry.register({ ...registry.get(name)!, timeoutMs: LIMIT_MS });
  return new ToolExecutor(registry);
}

async function answeredLate(id: string, name: string, input: Record<string, unknown>) {
  const ctx = context();
  const tools = executor();
  await tools.execute({ id: `${id}-read`, name: 'read_file', input: { path: 'note.txt' } }, ctx);
  const pending = tools.execute({ id, name, input }, ctx);
  let early: unknown;
  void pending.then((result) => { early = result.content; }, (error: unknown) => { early = error; });
  for (let i = 0; i < 200 && !isAwaitingAnswer(id) && early === undefined; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(isAwaitingAnswer(id), String(early)).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, LIMIT_MS * 4));
  expect(resolveApproval(id, 'approved')).toBe(true);
  return pending;
}

describe('an approval given long after the tool\u2019s own limit', () => {
  it('still makes the edit', async () => {
    const result = await answeredLate('e1', 'edit_file', { edits: [{ path: 'note.txt', search: 'one', replace: 'two', rationale: 'asked' }] });
    expect(result.isError, result.content).not.toBe(true);
    expect(readFileSync(path.join(root, 'note.txt'), 'utf8')).toBe('two\n');
  });

  it('still creates the file', async () => {
    const result = await answeredLate('c1', 'create_files', { files: [{ path: 'new.txt', content: 'made\n', rationale: 'asked' }] });
    expect(result.isError, result.content).not.toBe(true);
    expect(readFileSync(path.join(root, 'new.txt'), 'utf8')).toBe('made\n');
  });
});
