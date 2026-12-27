import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/code-space/mcp/servers/route';
import { mcpApprovalPromptId, requestMcpServerApproval, unapprovedMcpServers } from '../mcp/approvalPrompt';
import { serverStatuses } from '../mcp/serverStatus';
import { getParkedToolCall } from '../pendingToolApproval';

let scratch: string;
let root: string;
const configure = (args: string[]) => writeFile(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { desk: { command: '/bin/echo', args } } }));
const approve = (fingerprint: string) => POST(new Request('http://localhost/api', { method: 'POST', body: JSON.stringify({ action: 'approve', name: 'desk', projectRoot: root, fingerprint }) }));
const row = async () => (await serverStatuses(root)).servers.find((server) => server.name === 'desk')!;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-approve-server-'));
  root = path.join(scratch, 'repo');
  await mkdir(root);
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(scratch, 'state'));
  vi.stubEnv('CODOPTIC_TRUST_FILE', path.join(scratch, 'trust.json'));
  await configure(['one']);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(scratch, { recursive: true, force: true });
});

describe('approving a tool server from its screen', () => {
  it('shows what it runs, approves exactly that, and answers the card a run left behind', async () => {
    const [pending] = await unapprovedMcpServers(root);
    await requestMcpServerApproval({ root, ...pending!, emitRuntime: async () => undefined });
    const shown = (await row()).approval!;
    expect(shown.card).toContain('Command: /bin/echo one');
    const answer = await approve(shown.fingerprint);
    expect(await answer.json()).toEqual({ ok: true });
    expect(await row()).toMatchObject({ state: 'not_checked' });
    expect((await row()).approval).toBeUndefined();
    expect(getParkedToolCall(mcpApprovalPromptId(root, 'desk', shown.fingerprint))).toBeFalsy();
  });

  it('refuses when the configuration changed after it was shown', async () => {
    const shown = (await row()).approval!;
    await configure(['two']);
    const answer = await approve(shown.fingerprint);
    expect(answer.status).toBe(409);
    expect(((await answer.json()) as { error: string }).error).toContain('changed since it was shown');
    expect((await row()).state).toBe('needs_approval');
  });
});
