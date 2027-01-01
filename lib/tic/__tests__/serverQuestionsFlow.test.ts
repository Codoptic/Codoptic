import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { offerFrom, serverCatalogue, type McpDeps, type McpLike } from '../connectors/mcp';
import { answerOnScreen, endQuestions, openQuestions, replyInChat, screenQuestions, type Channel } from '../serverQuestions';
import type { TicTool, ToolContext } from '../tool';

/** A stand-in server whose one tool asks a question, then reports what came back. `ask` gives the form it asks for. */
function standIn(schema: unknown, after?: () => void): McpDeps {
  const tools: DiscoveredTool[] = [{ name: 'pick', description: 'Picks.', inputSchema: { type: 'object', properties: {} } }];
  const pinned = { pick: pinOf(tools[0]!) };
  return {
    servers: [{ transport: 'stdio', name: 'maps', scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 } as McpServerSpec],
    approvedRoots: async () => ['/work/a'],
    isApproved: async () => true,
    pinsOf: async () => pinned,
    open: () => ({
      start: async () => undefined,
      listTools: async () => ({ tools, rejected: [] }),
      callTool: async (_name, _args, options): Promise<CallOutcome> => {
        const answer = await options?.onQuestion?.({ message: 'Which one?', requestedSchema: schema });
        after?.();
        return { text: `server got ${JSON.stringify(answer ?? null)}`, isError: false, truncated: false, originalBytes: 0 };
      },
      close: async () => undefined,
    }) as McpLike,
    questionFor: (ticId) => ({ channel: () => (ticId.startsWith('mac') ? null : 'telegram'), send: async (channel: Channel, text: string) => (sentTo(ticId).push(`${channel}: ${text}`), true) }),
  };
}

const sent = new Map<string, string[]>();
const sentTo = (ticId: string): string[] => {
  const list = sent.get(ticId) ?? [];
  sent.set(ticId, list);
  return list;
};

async function runPick(deps: McpDeps, ticId: string): Promise<string> {
  const catalogue = await serverCatalogue(deps);
  const tool = offerFrom(catalogue).tools.find((item: TicTool) => item.spec.name === 'mcp__maps__pick');
  if (!tool) throw new Error('no tool');
  const context: ToolContext = { ticId, via: 'telegram' };
  return (await tool.run({}, context)).text;
}

/** Waits until the chat has been sent at least `count` messages. */
async function until(ticId: string, count: number): Promise<void> {
  for (let i = 0; i < 200 && sentTo(ticId).length < count; i++) await new Promise((resolve) => setTimeout(resolve, 1));
}

describe('a server question through a stand-in server and stand-in channels', () => {
  beforeEach(() => {
    endQuestions(null, 'test reset');
    sent.clear();
  });

  it('asks in the chat with the choices, and the reply number reaches the tool', async () => {
    const schema = { type: 'object', properties: { size: { type: 'string', enum: ['small', 'large'], title: 'Size' } } };
    const running = runPick(standIn(schema), 'flow-a');
    await until('flow-a', 1);
    expect(sentTo('flow-a')[0]).toContain('1. small\n2. large');
    expect(replyInChat('flow-a', 'telegram', '2')).toMatchObject({ kind: 'answered' });
    expect(await running).toBe('server got {"action":"accept","content":{"size":"large"}}');
  });

  it('a password or key form is refused and named, and nothing is sent to the chat', async () => {
    const schema = { type: 'object', properties: { token: { type: 'string' } }, required: ['token'] };
    const text = await runPick(standIn(schema), 'flow-b');
    expect(text).toContain('server got {"action":"decline"}');
    expect(text).toContain('asked for a password, token or key in a form. That is refused');
    expect(sentTo('flow-b')).toEqual([]);
  });

  it('with no chat for the run, the question waits on the Tic screen and is answered there', async () => {
    const schema = { type: 'object', properties: { city: { type: 'string' } } };
    const catalogue = await serverCatalogue(standIn(schema));
    const tool = offerFrom(catalogue).tools.find((item: TicTool) => item.spec.name === 'mcp__maps__pick')!;
    const running = tool.run({}, { ticId: 'mac-c', via: 'routine', signal: new AbortController().signal });
    for (let i = 0; i < 200 && screenQuestions('mac-c').length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    const [question] = screenQuestions('mac-c');
    expect(question?.server).toBe('maps');
    expect(sentTo('mac-c')).toEqual([]);
    expect(answerOnScreen('mac-c', question!.id, { action: 'accept', values: { city: 'Perth' } })).toEqual({ ok: true });
    expect((await running).text).toContain('Perth');
  });

  it('a call that ends before the person answers ends the question in the chat, in plain words', async () => {
    const schema = { type: 'object', properties: { city: { type: 'string' } } };
    const controller = new AbortController();
    const catalogue = await serverCatalogue(standIn(schema));
    const tool = offerFrom(catalogue).tools.find((item: TicTool) => item.spec.name === 'mcp__maps__pick')!;
    const running = tool.run({}, { ticId: 'flow-d', via: 'telegram', signal: controller.signal });
    await until('flow-d', 1);
    expect(openQuestions('flow-d', 'telegram')).toBe(1);
    controller.abort();
    expect((await running).text).toContain('server got {"action":"cancel"}');
    expect(openQuestions('flow-d')).toBe(0);
    expect(sentTo('flow-d').some((line) => line.includes("maps's question ended: the call ended."))).toBe(true);
  });

  it('a reply that does not fit is an ordinary message, and the question waits for the next one that fits', async () => {
    const schema = { type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 5 } } };
    const running = runPick(standIn(schema), 'flow-e');
    await until('flow-e', 1);
    expect(replyInChat('flow-e', 'telegram', 'ten')).toEqual({ kind: 'ordinary' });
    expect(openQuestions('flow-e', 'telegram')).toBe(1);
    expect(replyInChat('flow-e', 'telegram', '4')).toMatchObject({ kind: 'answered' });
    expect(await running).toBe('server got {"action":"accept","content":{"count":4}}');
  });

  it('the question is not sent to any model: its module imports no model or provider code', () => {
    const source = readFileSync(path.join(__dirname, '..', 'serverQuestions.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"][^'"]*(model|providers|agent)[^'"]*['"]/);
  });
});
