import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderId, ToolSpec } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Re-bench sys6: on FreeRouter, whose chat route ends a request at 275 s, a 70 KB spec written in one create_files call
// at about 60 tokens a second was killed three times at about 278 s.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      yield { type: 'final', turn };
    },
  };
});

const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-reply-deadline-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function context(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-deadline', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

async function firstRequest(providerId: ProviderId): Promise<{ maxTokens?: number; createFiles?: string; contentRequired?: boolean; contentOffered?: boolean; system?: string }> {
  let seen: { maxTokens?: number; createFiles?: string; contentRequired?: boolean; contentOffered?: boolean; system?: string } = {};
  vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
    const tools = args[2] as ToolSpec[];
    const messages = args[1] as Array<{ role: string; content: string }>;
    const createFiles = tools.find((spec) => spec.name === 'create_files');
    const items = (createFiles?.inputSchema as { properties?: { files?: { items?: { required?: string[]; properties?: Record<string, unknown> } } } } | undefined)?.properties?.files?.items;
    seen = { maxTokens: (args[3] as { maxTokens?: number }).maxTokens, createFiles: createFiles?.description, contentRequired: items?.required?.includes('content'), contentOffered: Boolean(items?.properties && 'content' in items.properties), system: messages.find((message) => message.role === 'system')?.content };
    return turn({ stopReason: 'end_turn', text: 'done' });
  });
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: write the spec');
  await loop.run(context(), { session: { id: providerId, model: 'test', apiKey: '' }, budget: new ToolBudget(10, 1), evidenceGate: false });
  return seen;
}

describe('a provider whose gateway ends requests after a fixed time', () => {
  it('asks for no more output than fits inside the deadline, and has files written without content in the call (sysC2)', async () => {
    const seen = await firstRequest('freerouter');
    // 60 tokens a second (assumed before any reply is measured) for 265 s, with a fifth kept in hand.
    expect(seen.maxTokens).toBe(Math.floor(60 * 265 * 0.8));
    expect(seen.createFiles).toMatch(/their text follows as your next replies/);
    expect(seen.contentRequired).toBe(false);
    // Not offered at all (re-bench sys19: an optional content field was still filled with the whole spec, twice).
    expect(seen.contentOffered).toBe(false);
    // Said once in the system message too: the description alone did not stop whole-spec replies (re-bench sys8).
    expect(seen.system?.match(/Reply size on this connection/g)).toHaveLength(1);
    expect(seen.system).toMatch(/Write files with create_files without content/);
  });

  it('leaves the output budget and create_files alone on a provider with no deadline', async () => {
    const seen = await firstRequest('nvidia');
    expect(seen.maxTokens).toBeUndefined();
    expect(seen.createFiles).toMatch(/over about 60 KB\)/);
    expect(seen.contentRequired).toBe(true);
    expect(seen.contentOffered).toBe(true);
    expect(seen.system).not.toMatch(/Reply size on this connection/);
  });

  it('halves the budget after a reply runs out of time, and restores it after one stopped at the budget well inside the time', async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const budgets: Array<number | undefined> = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      budgets.push((args[3] as { maxTokens?: number }).maxTokens);
      if (budgets.length === 1) {
        clock += 260_000;
        throw Object.assign(new Error('gateway timeout'), { timedOut: true, retryAfterMs: 1_000 });
      }
      // Stopped at the budget after 50 s of a 265 s deadline, at the same 60 tokens a second.
      if (budgets.length === 2) {
        clock += 50_000;
        return turn({ stopReason: 'max_tokens', text: 'part', usage: { promptTokens: 10, completionTokens: 3_000, totalTokens: 3_010 } });
      }
      return turn({ toolCalls: [{ id: 'c', name: 'attempt_completion', input: { summary: 'done' } }] });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 6), evidenceGate: false });
    vi.restoreAllMocks();
    const full = Math.floor(60 * 265 * 0.8);
    expect(budgets.slice(0, 3)).toEqual([full, Math.floor(full / 2), full]);
  });

  it('does not raise the budget after a reply cut off at the limit: the reply is split instead', async () => {
    const budgets: Array<number | undefined> = [];
    const events: string[] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      budgets.push((args[3] as { maxTokens?: number }).maxTokens);
      return budgets.length === 1 ? turn({ stopReason: 'max_tokens', text: '' }) : turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    const ctx = { ...context(), emitRuntime: async (type: string) => { events.push(type); } } as unknown as CodeAgentContext;
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 2), evidenceGate: false });
    expect(budgets).toHaveLength(2);
    expect(budgets[1]).toBe(budgets[0]);
    expect(events).not.toContain('model.output_escalated');
  });
});
