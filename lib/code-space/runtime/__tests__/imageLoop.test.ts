// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { alreadyRead } from './alreadyRead';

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
const mockedTurn = vi.mocked(chatTurnWithTools);

// A picture from read_file reaches a model that takes images, only the latest few stay in the thread, and the saved
// thread never carries picture bytes.

let root: string;
let seen: ChatMessage[][];
beforeEach(async () => {
  mockedTurn.mockReset();
  seen = [];
  root = await mkdtemp(path.join(process.cwd(), '.tmp-image-loop-'));
  for (let i = 1; i <= 5; i++) {
    await writeFile(path.join(root, `s${i}.png`), await sharp({ create: { width: 20 + i, height: 20, channels: 3, background: { r: 10 * i, g: 0, b: 0 } } }).png().toBuffer());
  }
  // Each call records a snapshot of the thread the provider was sent.
  mockedTurn.mockImplementation(async (_session, messages) => {
    seen.push(JSON.parse(JSON.stringify(messages)) as ChatMessage[]);
    const calls = seen.length;
    if (calls <= 5) {
      return { text: '', stopReason: 'tool_use', toolCalls: [{ id: `c${calls}`, name: 'read_file', input: { path: `s${calls}.png` } }] } as AssistantTurn;
    }
    return { text: 'done', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn;
  });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function context(): CodeAgentContext {
  return {
    root, runId: 'run-img', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

async function run(session: { id: 'openai' | 'freerouter'; model: string }) {
  const loop = new CodeAgentLoop();
  loop.seed('system', 'look at the screenshots');
  await loop.run(context(), { session: { ...session, apiKey: '' }, budget: new ToolBudget(30, 60) });
  return loop;
}
const imagesIn = (messages: ChatMessage[]) => messages.flatMap((m) => m.toolResults ?? []).filter((r) => r.images?.length).length;

describe('pictures in the thread', () => {
  it('a model that takes images is sent the picture, and only the latest three stay', async () => {
    await run({ id: 'openai', model: 'gpt-4o' });
    expect(imagesIn(seen[1]!)).toBe(1);
    expect(imagesIn(seen[2]!)).toBe(2);
    expect(imagesIn(seen[3]!)).toBe(3);
    // The fourth and fifth pictures push the oldest out; their text stays so the model still knows what it looked at.
    expect(imagesIn(seen[5]!)).toBe(3);
    const results = seen[5]!.flatMap((m) => m.toolResults ?? []);
    expect(results[0]!.images).toBeUndefined();
    expect(results[0]!.content).toMatch(/s1\.png is a PNG image/);
    expect(results[4]!.images).toHaveLength(1);
  });

  it('a model that cannot take images gets descriptions only', async () => {
    await run({ id: 'freerouter', model: 'fr-code' });
    expect(imagesIn(seen[5]!)).toBe(0);
    expect(seen[1]!.flatMap((m) => m.toolResults ?? [])[0]!.content).toMatch(/s1\.png is a PNG image, 21 x 20 pixels/);
  });

  it('the saved thread carries no picture bytes', async () => {
    const loop = await run({ id: 'openai', model: 'gpt-4o' });
    const saved = JSON.stringify(loop.exportThread());
    expect(saved).not.toMatch(/"images"/);
    expect(saved).toMatch(/s5\.png is a PNG image/);
  });
});
