/** Ten ordinary sessions through the real functions: each one is a thing a person does on an ordinary day. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import type { CallOutcome, DiscoveredTool } from '@/lib/code-space/runtime/mcp/session';
import { pinOf } from '@/lib/code-space/runtime/mcp/manager';
import { fillAsks } from '@/lib/plugins/fill';
import { catalogueApp } from '@/lib/plugins/catalogue';
import { serverCatalogue, type McpDeps, type McpLike } from '../connectors/mcp';
import { endQuestions, askInChat, openQuestions, replyInChat, type Channel } from '../serverQuestions';
import { turnServerTools } from '../service';
import { newId } from '../store';
import type { TicTool } from '../tool';

const stdio = (name: string): McpServerSpec => ({ transport: 'stdio', name, scope: 'user', command: 'node', args: ['fake.js'], env: {}, timeoutMs: 30_000 }) as McpServerSpec;
const tools = (prefix: string, count: number): DiscoveredTool[] => Array.from({ length: count }, (_, i) => ({ name: `${prefix}_${i}`, description: `Tool ${i}.`, inputSchema: { type: 'object', properties: {} } }));

/** Two stand-in servers. `asks` makes the tool `pick` on maps ask a question; `log` keeps what was sent to each chat. */
function world(options: { asks?: unknown; log?: Map<string, string[]>; channel?: Channel } = {}): McpDeps {
  const servers: Record<string, DiscoveredTool[]> = { maps: [{ name: 'pick', description: 'Picks.', inputSchema: { type: 'object', properties: {} } }, ...tools('m', 3)], files: tools('f', 5) };
  const pinned = Object.fromEntries(Object.entries(servers).map(([name, list]) => [name, Object.fromEntries(list.map((item) => [item.name, pinOf(item)]))]));
  const chat = (ticId: string): string[] => {
    const list = options.log?.get(ticId) ?? [];
    options.log?.set(ticId, list);
    return list;
  };
  return {
    servers: [stdio('maps'), stdio('files')],
    approvedRoots: async () => ['/work/a'],
    isApproved: async () => true,
    pinsOf: async (_root, name) => pinned[name],
    open: (spec) => ({
      start: async () => undefined,
      listTools: async () => ({ tools: servers[spec.name] ?? [], rejected: [] }),
      callTool: async (_name, _args, callOptions): Promise<CallOutcome> => {
        if (!options.asks) return { text: 'done', isError: false, truncated: false, originalBytes: 0 };
        const answer = await callOptions?.onQuestion?.({ message: 'Which one?', requestedSchema: options.asks });
        return { text: `answered ${JSON.stringify(answer ?? null)}`, isError: false, truncated: false, originalBytes: 0 };
      },
      close: async () => undefined,
    }) as McpLike,
    questionFor: (ticId) => ({
      channel: () => options.channel ?? 'telegram',
      send: async (channel, text) => (chat(ticId).push(`${channel}: ${text}`), true),
    }),
  };
}

const names = (list: TicTool[]): string[] => list.map((item) => item.spec.name);
const summary = (list: TicTool[]): string => list.find((item) => item.spec.name === 'find_server_tools')?.spec.description ?? '';
const source = (deps: McpDeps) => ({ catalogue: serverCatalogue(deps), apps: Promise.resolve([] as TicTool[]) });

let home: string;
const previous = process.env.CODOPTIC_STATE_DIR;
beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-sessions-'));
  process.env.CODOPTIC_STATE_DIR = home;
});
afterAll(async () => {
  process.env.CODOPTIC_STATE_DIR = previous;
  await rm(home, { recursive: true, force: true });
});

describe('ten ordinary sessions', () => {
  it('1. a plain Tic turn with no apps connected offers no app tools and no summary line', async () => {
    const list = await turnServerTools(newId('tic'), 'What is on today?', { catalogue: Promise.resolve({ built: [], failed: 0, remote: 0, waiting: 0, details: [] }), apps: Promise.resolve([]) });
    expect(list).toEqual([]);
  });

  it('2. a person asks for a folder app, and the names of servers that lost tools are right for that turn', async () => {
    const deps = world();
    const list = await turnServerTools(newId('tic'), 'Use the maps server, please', source(deps));
    expect(names(list)).toContain('mcp__maps__pick');
    // Nine tools fit the twelve that are offered straight away, so nothing is left out and no summary line is added.
    expect(summary(list)).toBe('');
  });

  it('3. a Filesystem connect with no folder is refused in words before anything starts', () => {
    const outcome = fillAsks(catalogueApp('filesystem')!, {});
    expect(outcome).toEqual({ ok: false, says: 'Type folder the app may use first.' });
  });

  it('4. a Shopify shop address with a slash is refused, and a plain shop name is filled', () => {
    expect(fillAsks(catalogueApp('shopify-customer')!, { shopDomain: 'shop.example/@other.example' })).toMatchObject({ ok: false });
    expect(fillAsks(catalogueApp('shopify-customer')!, { shopDomain: 'my-shop.myshopify.com' })).toEqual({ ok: true, url: 'https://my-shop.myshopify.com/customer/api/mcp' });
  });

  it('5. a maps question asks for a yes or no in Telegram, and the person says yes', async () => {
    const log = new Map<string, string[]>();
    const deps = world({ asks: { type: 'object', properties: { ok: { type: 'boolean', title: 'Use toll roads?' } } }, log });
    const list = await turnServerTools('s5', 'Pick one', source(deps));
    const pending = list.find((item) => item.spec.name === 'mcp__maps__pick')!.run({}, { ticId: 's5', via: 'telegram' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(log.get('s5')?.[0]).toContain('Reply yes or no, or skip.');
    expect(replyInChat('s5', 'telegram', 'yes')).toMatchObject({ kind: 'answered' });
    expect((await pending).text).toBe('answered {"action":"accept","content":{"ok":true}}');
  });

  it('6. a files question in WhatsApp is skipped, and the tool says the person skipped it', async () => {
    const log = new Map<string, string[]>();
    const deps = world({ asks: { type: 'object', properties: { pick: { type: 'string', enum: ['a', 'b'] } } }, log, channel: 'whatsapp' });
    const list = await turnServerTools('s6', 'Pick one', source(deps));
    const pending = list.find((item) => item.spec.name === 'mcp__maps__pick')!.run({}, { ticId: 's6', via: 'whatsapp' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(replyInChat('s6', 'whatsapp', 'skip')).toMatchObject({ kind: 'answered' });
    expect((await pending).text).toContain('The person skipped the question from "maps".');
  });

  it('7. a reply that is plainly a chat message is not taken as an answer', async () => {
    const pending = askInChat({ ticId: 's7', channel: 'telegram', server: 'maps', message: 'Which city?', fields: [{ name: 'city', title: 'City', kind: 'text', required: true, maxLength: 80 }] }, async () => true);
    // Free text is not an answer unless it replies to the question or starts with "answer": the question stays open.
    expect(replyInChat('s7', 'telegram', 'Thanks, that is all for today, bye')).toEqual({ kind: 'ordinary' });
    expect(openQuestions('s7')).toBe(1);
    endQuestions('s7', 'test reset');
    await pending;
    expect(openQuestions('s7')).toBe(0);
  });

  it('8. two jobs ask two questions in one chat, and each gets only its own answer', async () => {
    const first = askInChat({ ticId: 's8', channel: 'telegram', server: 'maps', message: 'Where?', fields: [{ name: 'a', title: 'A', kind: 'text', required: true, maxLength: 80 }] }, async () => true);
    const second = askInChat({ ticId: 's8', channel: 'telegram', server: 'files', message: 'Which file?', fields: [{ name: 'b', title: 'B', kind: 'text', required: true, maxLength: 80 }] }, async () => true);
    replyInChat('s8', 'telegram', 'answer: Sydney');
    expect(await first).toEqual({ action: 'accept', content: { a: 'Sydney' } });
    replyInChat('s8', 'telegram', 'answer: report.pdf');
    expect(await second).toEqual({ action: 'accept', content: { b: 'report.pdf' } });
  });

  it('9. the person stops Tic while a question waits: the question ends once and nothing is answered late', async () => {
    const controller = new AbortController();
    const pending = askInChat({ ticId: 's9', channel: 'telegram', server: 'maps', message: 'Where?', fields: [{ name: 'a', title: 'A', kind: 'text', required: true, maxLength: 80 }], signal: controller.signal }, async () => true);
    expect(replyInChat('s9', 'telegram', 'stop')).toEqual({ kind: 'stopped' });
    expect(await pending).toEqual({ action: 'cancel' });
    expect(replyInChat('s9', 'telegram', 'late answer')).toEqual({ kind: 'none' });
    controller.abort();
  });

  it('10. Codoptic restarts with a question open: it ends in the chat in plain words, and the next start has none', async () => {
    const sent: string[] = [];
    const pending = askInChat({ ticId: 's10', channel: 'whatsapp', server: 'maps', message: 'Where?', fields: [{ name: 'a', title: 'A', kind: 'text', required: true, maxLength: 80 }] }, async (text) => (sent.push(text), true));
    endQuestions(null, 'Codoptic restarted');
    expect(await pending).toEqual({ action: 'cancel' });
    expect(sent).toContain("maps's question ended: Codoptic restarted.");
    expect(openQuestions()).toBe(0);
  });
});
