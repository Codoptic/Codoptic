import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/code-space/tool-calls/[toolCallId]/approve/route';
import { TERMINAL_APPROVAL_HEADER, enableTerminalApproval, readTerminalApprovalSecret, terminalApprovalFile } from '@/lib/security/terminalApproval';
import { HOOK_TRUST_TOOL, MCP_APPROVAL_TOOL, TRUST_TOOL } from '../../approvalKinds';
import { isAwaitingAnswer, parkToolCall, resetPendingApprovals, waitForApproval, type ParkedToolCall } from '../pendingToolApproval';
import { buildSeatbeltProfile, seatbeltWorks } from '../sandboxRuntime';

let dir: string;
let saved: string | undefined;

beforeEach(() => {
  saved = process.env.CODOPTIC_STATE_DIR;
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codoptic-approve-scope-')));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  enableTerminalApproval();
  resetPendingApprovals();
});
afterEach(() => {
  resetPendingApprovals();
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

const park = (id: string, more: Partial<ParkedToolCall> = {}) => {
  parkToolCall({ toolCallId: id, runId: 'run-1', name: 'run_command', input: { command: 'npm test' }, createdAt: 1, ...more });
  return waitForApproval(id);
};
// The proxy has let the request in by its secret, so the header is there; a page's request has none.
const approve = (id: string, body: object, terminal = true) =>
  POST(new Request(`http://localhost/api/code-space/tool-calls/${id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(terminal ? { [TERMINAL_APPROVAL_HEADER]: readTerminalApprovalSecret() } : {}) }, body: JSON.stringify(body) }), { params: Promise.resolve({ toolCallId: id }) });

describe('what an approval from a terminal or editor can do', () => {
  it('approves a waiting step once, and for its run', async () => {
    const first = park('t1');
    expect((await approve('t1', { scope: 'once' })).status).toBe(200);
    await expect(first).resolves.toBe('approved');
    const second = park('t2');
    expect((await approve('t2', { scope: 'session' })).status).toBe(200);
    await expect(second).resolves.toBe('approved');
  });

  it('never saves an always rule, and the step goes on waiting', async () => {
    void park('t3', { suggestedRule: 'run_command(npm test)' });
    const response = await approve('t3', { scope: 'always' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('Always allow is set in Codoptic');
    expect(isAwaitingAnswer('t3')).toBe(true);
  });

  it.each([
    ['a macOS permission', { name: 'computer', setup: 'screen' as const }],
    ['trust in a project', { name: TRUST_TOOL }],
    ['trust in a hook', { name: HOOK_TRUST_TOOL }],
    ['a tool server', { name: MCP_APPROVAL_TOOL }],
  ])('leaves %s to Codoptic on the Mac', async (_what, more) => {
    void park('t4', more);
    const response = await approve('t4', { scope: 'once' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('answered in Codoptic on your Mac');
    expect(isAwaitingAnswer('t4')).toBe(true);
  });
});

describe.runIf(process.platform === 'darwin' && seatbeltWorks())('the secret and a sandboxed command', () => {
  it.each(['ordinary', 'approved to leave the sandbox'])('cannot be read, moved, replaced or linked (%s)', (kind) => {
    const project = path.join(dir, 'project');
    mkdirSync(project, { recursive: true });
    const key = terminalApprovalFile();
    const secret = readFileSync(key, 'utf8').trim();
    const profile = buildSeatbeltProfile({ root: project, network: true, minimal: kind !== 'ordinary' });
    const run = (command: string) => spawnSync('sandbox-exec', ['-p', profile, 'sh', '-c', command], { cwd: project, encoding: 'utf8' });
    const state = path.dirname(key);
    for (const command of [`cat '${key}'`, `ln '${key}' k; cat k`, `mv '${key}' k; cat k`, `mv '${state}' s; cat s/*.key`, `mv '${dir}' '${dir}-b'; cat '${dir}-b'/state/*.key`]) {
      expect(run(command).stdout, command).not.toContain(secret);
    }
    run(`echo planted > '${key}'`);
    expect(readFileSync(key, 'utf8').trim()).toBe(secret);
    // Ordinary work with files and folders is untouched.
    expect(run('mkdir a && echo x > a/f && mv a b && rm -r b && echo done').stdout.trim()).toBe('done');
    expect(existsSync(key)).toBe(true);
  });
});
