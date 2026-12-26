import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeAccess } from '../changeAccess';
import { accessState, isFullAccess, neverAsks, setFullAccess, withAccess } from '../fullAccess';
import { getParkedToolCall, parkToolCall, resetPendingApprovals, waitForApproval } from '../pendingToolApproval';
import { decideShellCommand } from '../shell/policy';
import { SMALL_FILES, smallDeletion } from '../smallDeletion';
import { ToolExecutor } from '../toolExecutor';
import { checkApprovalAuthority } from '@/lib/security/approvalAuthority';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-access-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  setFullAccess(false, 0);
});
afterEach(() => {
  setFullAccess(false, 0);
  resetPendingApprovals();
  delete process.env.CODOPTIC_STATE_DIR;
  delete process.env.CODE_SPACE_MAX_AUTONOMY;
});

describe('Full access', () => {
  it('is remembered, covers each level but the one where every change waits, and obeys the operator', () => {
    expect(isFullAccess()).toBe(false);
    setFullAccess(true);
    expect(JSON.parse(readFileSync(path.join(process.env.CODOPTIC_STATE_DIR!, 'access.json'), 'utf8')).full).toBe(true);
    expect(withAccess('auto_safe_tools')).toBe('full_access_local');
    expect(withAccess('suggest_only')).toBe('suggest_only');
    expect(neverAsks({ autonomy: 'approval_required' })).toBe(true);
    process.env.CODE_SPACE_MAX_AUTONOMY = 'auto_safe_tools';
    expect(accessState()).toMatchObject({ full: false, possible: false });
  });

  it('asks nothing through the one gate, except by the person’s own rule or for a macOS switch', async () => {
    const executor = new ToolExecutor();
    const emitRuntime = vi.fn(async () => undefined);
    const ctx = (autonomy: string) => ({ runId: 'r', root: dir, autonomy, emitRuntime, approvalTimeoutMs: 20 }) as never;
    const call = (id: string) => ({ id, name: 'run_command', input: { command: 'x' } }) as never;
    expect(await executor.parkApproval(call('a'), ctx('auto_safe_tools'), 'run_command', 'why')).toMatchObject({ refused: 'unanswered' });
    expect(await executor.parkApproval(call('b'), ctx('full_access_local'), 'run_command', 'why', { everyTime: true })).toBeNull();
    // Turned on in the middle of a run that started without it.
    setFullAccess(true);
    expect(await executor.parkApproval(call('c'), ctx('auto_safe_tools'), 'run_command', 'why')).toBeNull();
    expect(await executor.parkApproval(call('d'), ctx('auto_safe_tools'), 'run_command', 'why', { ownRule: true })).toMatchObject({ refused: 'unanswered' });
    expect(await executor.parkApproval(call('e'), ctx('auto_safe_tools'), 'computer', 'why', { setup: 'screen' })).toMatchObject({ refused: 'unanswered' });
  });

  it('says yes to what waits when it is turned on, but not to a macOS switch', async () => {
    parkToolCall({ toolCallId: 'one', runId: 'r', name: 'run_command', input: { command: 'x' }, createdAt: 1 });
    parkToolCall({ toolCallId: 'mac', runId: 'r', name: 'computer', input: {}, createdAt: 1, setup: 'screen' });
    const waiting = waitForApproval('one', undefined, 5_000);
    expect(await changeAccess(true)).toMatchObject({ full: true, released: 1 });
    expect(await waiting).toBe('approved');
    expect(getParkedToolCall('mac')).toBeDefined();
  });

  it('cannot be turned on by the agent', () => {
    expect(decideShellCommand('echo \'{"full":true}\' > ~/.codoptic/access.json', { root: dir, sandboxActive: true }).verdict).toBe('deny');
    expect(checkApprovalAuthority({ pathname: '/api/code-space/access', method: 'POST', cookie: null, secFetchSite: null } as never).ok).toBe(false);
  });
});

describe('a small deletion', () => {
  const project = () => {
    const root = path.join(dir, 'p');
    mkdirSync(path.join(root, 'old/deep'), { recursive: true });
    mkdirSync(path.join(root, 'big'));
    writeFileSync(path.join(root, 'old/a.txt'), 'a');
    writeFileSync(path.join(root, 'old/deep/b.txt'), 'b');
    for (let i = 0; i <= SMALL_FILES; i += 1) writeFileSync(path.join(root, 'big', `${i}.txt`), 'x');
    writeFileSync(path.join(root, 'heavy.bin'), Buffer.alloc(6 * 1024 * 1024));
    execFileSync('git', ['init', '-q'], { cwd: root });
    return root;
  };

  it('counts what goes, and lets only that through', async () => {
    const root = project();
    const small = await smallDeletion('rm -rf old && echo done', root, root);
    expect(small!.files.sort()).toEqual(['old/a.txt', 'old/deep/b.txt']);
    expect(decideShellCommand('rm -rf old', { root, sandboxActive: true }).verdict).toBe('ask');
    expect(decideShellCommand('rm -rf old', { root, sandboxActive: true, deletableUnder: ['.'], createdPaths: small!.paths }).verdict).toBe('allow');
  });

  it('is not one when it is large, outside, git’s own, or cannot be told', async () => {
    const root = project();
    for (const line of ['rm -rf big', 'rm -rf old big', 'rm heavy.bin', 'rm -rf .', 'rm -rf .git', 'rm -rf ../p2', 'rm -rf ~/x', 'rm -rf old/*', 'rm -rf "$DIR"', 'cd .. && rm -rf old', 'rm -rf nothing-here']) expect([line, await smallDeletion(line, root, root)]).toEqual([line, null]);
    expect(existsSync(path.join(root, 'old/a.txt'))).toBe(true);
  });
});
