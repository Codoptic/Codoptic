import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { askToCompact, compactSavedThread, contextUse } from '../contextControl';
import { PermissionManager } from '../permissionManager';
import { loadSessionThread, saveSessionThread, threadDigest } from '../sessionThreadStore';
import { TerminalRunner } from '../terminalRunner';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

const session = { id: 'freerouter' as const, model: 'nvidia/nvidia/nemotron-3-ultra-550b-a55b', apiKey: 'k' };
const long = (): ChatMessage[] => [
  { role: 'system', content: 'Rules.' },
  { role: 'user', content: 'Build the login page.' },
  ...Array.from({ length: 12 }, (_, index): ChatMessage[] => [
    { role: 'assistant', content: '', toolCalls: [{ id: `c${index}`, name: 'read_file', input: { path: `src/${index}.ts` } }] },
    { role: 'tool', content: '', toolResults: [{ toolCallId: `c${index}`, content: 'x'.repeat(4_000) }] },
  ]).flat(),
  { role: 'user', content: 'Now add a logout button.' },
  { role: 'assistant', content: 'Added it.' },
];

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-context-'));
  vi.stubEnv('CODE_SPACE_SESSION_THREAD_DIR', dir);
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const save = (messages: ChatMessage[]) => saveSessionThread({ sessionId: 's', root: dir, messages, savedAt: Date.now(), turns: 2, userMessageCount: 2, turnMarks: [{ ordinal: 1, index: 1, digest: threadDigest('Build the login page.') }, { ordinal: 2, index: 26, digest: threadDigest('Now add a logout button.') }] });

describe('/context', () => {
  it('says what fills the conversation, and the parts add up', () => {
    const use = contextUse(long(), session.model);
    expect(use.parts.reduce((sum, part) => sum + part.tokens, 0)).toBe(use.tokens);
    expect(use.parts.find((part) => part.name === 'Files, commands and searches')!.tokens).toBeGreaterThan(10_000);
    expect(use.shortensAt).toBeLessThan(use.window);
  });
});

describe('/compact between runs', () => {
  it('keeps the request, the last turn, what the person asked to keep and the summary, and stays a conversation that can go on', async () => {
    await save(long());
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'The login page uses a cookie.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const outcome = await compactSavedThread({ sessionId: 's', root: dir, session, focus: 'the cookie name', isBusy: () => false });
    expect(outcome).toMatchObject({ ok: true, byModel: true });
    const kept = (await loadSessionThread('s', dir, 3))!;
    const text = kept.messages.map((message) => message.content).join('\n');
    for (const words of ['Build the login page.', 'Now add a logout button.', 'Added it.', 'the cookie name', 'uses a cookie']) expect(text).toContain(words);
    expect(kept.messages.length).toBeLessThan(12);
    for (const mark of kept.turnMarks ?? []) expect(threadDigest(kept.messages[mark.index]!.content)).toBe(mark.digest);
    // Every tool result still follows the call it answers.
    kept.messages.forEach((message, index) => { if (message.role === 'tool') expect(kept.messages[index - 1]?.toolCalls?.length).toBeGreaterThan(0); });
  });

  it('works without the model, and changes nothing for a short conversation or one that is busy again', async () => {
    vi.mocked(chatTurnWithTools).mockRejectedValue(new Error('down'));
    await save(long().slice(0, 4));
    expect((await compactSavedThread({ sessionId: 's', root: dir, session, isBusy: () => false })).ok).toBe(false);
    await save(long());
    expect((await compactSavedThread({ sessionId: 's', root: dir, session, isBusy: () => true })).ok).toBe(false);
    expect((await loadSessionThread('s', dir))!.messages).toHaveLength(long().length);
    expect(await compactSavedThread({ sessionId: 's', root: dir, session, isBusy: () => false })).toMatchObject({ ok: true, byModel: false });
  });

  it('shortens up to a message and keeps that message and what follows word for word', async () => {
    await save(long());
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'The login page uses a cookie.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const outcome = await compactSavedThread({ sessionId: 's', root: dir, session, cut: { side: 'upTo', role: 'user', text: 'Now add a logout button.' }, isBusy: () => false });
    expect(outcome).toMatchObject({ ok: true });
    const kept = (await loadSessionThread('s', dir, 3))!;
    const text = kept.messages.map((message) => message.content).join('\n');
    expect(text).toContain('Now add a logout button.');
    expect(text).toContain('Added it.');
    expect(kept.messages.at(-1)?.content).toBe('Added it.');
    expect(kept.messages.length).toBeLessThan(long().length);
  });

  it('shortens from a message and keeps what came before it word for word', async () => {
    await save(long());
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'The login page uses a cookie.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const outcome = await compactSavedThread({ sessionId: 's', root: dir, session, cut: { side: 'from', role: 'user', text: 'Build the login page.' }, isBusy: () => false });
    expect(outcome).toMatchObject({ ok: true });
    const kept = (await loadSessionThread('s', dir, 3))!;
    expect(kept.messages[0]?.content).toBe('Rules.');
    expect(kept.messages.some((message) => message.harness === 'note')).toBe(true);
    expect(kept.messages.length).toBeLessThan(long().length);
  });
});

describe('/compact when a message is sent meanwhile', () => {
  it('never puts the older conversation over the newer one', async () => {
    await save(long());
    vi.mocked(chatTurnWithTools).mockImplementation(async () => {
      await saveSessionThread({ sessionId: 's', root: dir, messages: [...long(), { role: 'user', content: 'One more thing.' }], savedAt: Date.now() + 5, turns: 3 });
      return { text: 'Summary.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn;
    });
    expect((await compactSavedThread({ sessionId: 's', root: dir, session, isBusy: () => false })).ok).toBe(false);
    expect((await loadSessionThread('s', dir))!.messages.at(-1)!.content).toBe('One more thing.');
  });
});

describe('/compact while the agent works', () => {
  it('shortens the live conversation at the next step, once', async () => {
    vi.mocked(chatTurnWithTools).mockResolvedValue({ text: 'Done.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn);
    const events: string[] = [];
    const ctx = {
      root: dir, runId: 'run-ask', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async (type: string) => { events.push(type); },
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.importThread(long());
    askToCompact('s', 'the button colour');
    await loop.run(ctx, { session, budget: new ToolBudget(5, 5), task: 'keep going', requireCompletionCall: false });
    expect(events.filter((type) => type === 'context.compacted')).toHaveLength(1);
    expect(loop.messages.map((message) => message.content).join('\n')).toContain('the button colour');
  });
});
