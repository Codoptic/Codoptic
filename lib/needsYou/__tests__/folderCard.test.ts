import { afterEach, describe, expect, it } from 'vitest';
import { requestMcpServerApproval } from '@/lib/code-space/runtime/mcp/approvalPrompt';
import { listParkedToolCalls, takeParkedToolCall } from '@/lib/code-space/runtime/pendingToolApproval';
import { requestHookTrust } from '@/lib/code-space/runtime/trustPrompt';
import { folderCard, needsYou } from '../collect';

afterEach(() => listParkedToolCalls('').forEach((call) => takeParkedToolCall(call.toolCallId)));
const sent: Array<Record<string, unknown>> = [];
const emitRuntime = async (_type: string, payload: Record<string, unknown>) => void sent.push(payload);

describe('a question about a folder in Needs you', () => {
  it('says what it asks and carries every command, on the Mac only', async () => {
    await requestHookTrust({ root: '/p/demo', digest: 'd'.repeat(40), commands: ['node check.js'], emitRuntime });
    const row = (await needsYou()).groups.waiting.find((item) => item.card?.tool === 'trust_hooks');
    expect(row).toMatchObject({ what: 'Trust these command hooks?', card: { target: 'Trust the command hooks in /p/demo', details: [{ text: 'node check.js' }] } });
    expect(row!.card!.reason).toContain('hooks.json');
    const phone = (await needsYou({ phone: true })).groups.waiting.find((item) => item.id === row!.id);
    expect(phone).toMatchObject({ what: 'Trust these command hooks?' });
    expect(phone).not.toHaveProperty('card');
  });

  it('shows what a tool server would run, not its fingerprint', async () => {
    await requestMcpServerApproval({ root: '/p/demo', spec: { name: 'notes', transport: 'stdio', command: 'npx', args: ['notes-server'], scope: 'project' } as never, card: 'Runs: npx notes-server', emitRuntime });
    const { card } = folderCard(listParkedToolCalls('')[0]!);
    expect(card).toMatchObject({ target: 'Use the tool server “notes” in /p/demo', details: [{ text: 'Runs: npx notes-server' }] });
  });

  it('leaves a step of a run to its own conversation', () => {
    expect(folderCard({ toolCallId: 'c1', runId: 'r1', name: 'run_command', input: { command: 'ls' }, createdAt: 1 })).toEqual({});
  });
});
