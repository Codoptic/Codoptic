import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { resetBackgroundJobs } from '../backgroundJobs';
import { AgentRuntimeRequestSchema } from '../run/schemas';

// Files dropped onto the Code chat, through the real runtime with the model scripted.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

let dir = '';
let root = '';
const savedState = process.env.CODOPTIC_STATE_DIR;
beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-attached-run-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'package.json'), '{}');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  vi.mocked(chatTurnWithTools).mockReset().mockResolvedValue({ text: 'Read.', toolCalls: [], stopReason: 'end_turn' });
  resetBackgroundJobs();
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  resetBackgroundJobs();
  await rm(dir, { recursive: true, force: true });
});

async function run(name: string, words: string) {
  const request = AgentRuntimeRequestSchema.parse({
    sessionId: 's-files', projectRoot: root, projectName: 'p', model: 'test', providerId: 'openai', apiKey: 'sk-test-not-real', mode: 'ask',
    messages: [{ role: 'user', content: 'What is in this?' }],
    files: [{ name, data: Buffer.from(words).toString('base64') }],
  });
  const events: { type: string; files?: { name: string }[]; status?: { id: string } }[] = [];
  await new AgentRuntime().run(request, (event) => {
    events.push(event as (typeof events)[number]);
  });
  return { events, sent: JSON.stringify(vi.mocked(chatTurnWithTools).mock.calls[0] ?? []) };
}

describe('files sent with a Code prompt', () => {
  it('keeps them, names them to the model and shows them under the message', async () => {
    const { events, sent } = await run('helper.ts', 'export const a = 1;');
    expect(events.find((event) => event.type === 'user_attachments')?.files?.map((file) => file.name)).toEqual(['helper.ts']);
    expect(sent).toContain('helper.ts (text');
  });

  it('says why a file it cannot read was not sent, and runs without it', async () => {
    const { events, sent } = await run('setup.exe', 'MZ');
    expect(events.find((event) => event.status?.id === 'files-not-sent')).toBeTruthy();
    expect(events.some((event) => event.type === 'user_attachments')).toBe(false);
    expect(sent).not.toContain('setup.exe');
  });
});
