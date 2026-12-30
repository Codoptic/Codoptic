/** Try: the agent's real read tools run, sends are only recorded, and the model judges each result with its reason shown. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { agentTools } from '../tools/agents';
import { saveTic } from '../store';
import type { TicTool } from '../tool';
import type { ToolContext } from '../tool';

const ctx = { ticId: 'x', via: 'phone', private: false } as unknown as ToolContext;

describe('try it', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-try-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('runs the real read tool, records the send as would do, and shows the model’s reason for each result', async () => {
    const tic = await saveTic({ name: 'Try me', colour: 'blue', about: '' });
    const { name: _n, ...rest } = blankAgent({
      name: 'Try me', purpose: 'Reads invoices and reminds.', instructions: 'List unpaid invoices, then send a reminder to Sam.',
      tools: ['invoices_list', 'mail_send'], sendsTo: ['sam@example.com'], starts: ['asked'],
      examples: [{ input: 'Two unpaid invoices', expected: 'Reminder drafted for Sam' }],
    });
    await putAgent(tic.id, { ...rest, paused: false });
    const listed = vi.fn(async () => ({ text: 'Invoice 42 unpaid' }));
    const sent = vi.fn(async () => ({ text: 'sent' }));
    const reads: TicTool = { spec: { name: 'invoices_list', description: '', inputSchema: { type: 'object', properties: {} } }, describe: () => ({ kind: 'read', preview: 'List invoices' }), run: listed };
    const send: TicTool = { spec: { name: 'mail_send', description: '', inputSchema: { type: 'object', properties: {} } }, describe: () => ({ kind: 'send', preview: 'Send mail' }), run: sent };
    const replies: string[] = [];
    const ask = vi.fn(async (prompt: string) => {
      replies.push(prompt);
      if (prompt.includes('Does the result meet')) return '{"passed": true, "why": "The reminder names Sam and the invoice."}';
      return 'Invoice 42 unpaid. Sending a reminder to Sam.';
    });
    const tools = agentTools({ ask, connected: () => ['invoices_list', 'mail_send'], allTools: () => [reads, send] });
    const tryAgent = tools.find((tool) => tool.spec.name === 'try_agent')!;
    const out = await tryAgent.run({ name: 'Try me' }, { ...ctx, ticId: tic.id } as ToolContext);
    expect(listed).toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(out.text).toMatch(/1 of 1 examples met/);
    expect(out.text).toMatch(/The reminder names Sam and the invoice\./);
  });

  it('a judge reply it cannot read is not a pass', async () => {
    const tic = await saveTic({ name: 'Unclear judge', colour: 'blue', about: '' });
    const { name: _n, ...rest } = blankAgent({ name: 'Unclear judge', purpose: 'Says hello.', instructions: 'Say hello.', tools: [], starts: ['asked'], examples: [{ input: 'Hi', expected: 'Hello' }] });
    await putAgent(tic.id, { ...rest, paused: false });
    const ask = vi.fn(async () => 'Hello there.');
    const tools = agentTools({ ask, connected: () => [] });
    const out = await tools.find((tool) => tool.spec.name === 'try_agent')!.run({ name: 'Unclear judge' }, { ...ctx, ticId: tic.id } as ToolContext);
    expect(out.text).toMatch(/0 of 1 examples met/);
    expect(out.text).toMatch(/no clear answer/);
  });
});
