import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { loadUserHooks } from '../userHooks';
import { recordEntry } from '../loopJournal/journal';
import { changeJournal } from '../loopJournal/store';
import { grantHookTrust } from '../workspaceTrust';

// Parity build, hooks: a PreCompact hook runs before the thread is summarised, once per compaction, and a failing one only
// leaves a notice.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const saved = { compact: process.env.CODE_SPACE_COMPACT_TOKENS, state: process.env.CODOPTIC_STATE_DIR, trust: process.env.CODOPTIC_TRUST_FILE };

let tmpDir: string;
let stateDir: string;
let compactions = 0;
let notices: string[] = [];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-precompact-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'precompact-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
  mockedTurn.mockReset();
  compactions = 0;
  notices = [];
  await mkdir(path.join(tmpDir, '.agent'), { recursive: true });
});
afterEach(async () => {
  for (const [key, name] of [['compact', 'CODE_SPACE_COMPACT_TOKENS'], ['state', 'CODOPTIC_STATE_DIR'], ['trust', 'CODOPTIC_TRUST_FILE']] as const) {
    if (saved[key] === undefined) delete process.env[name];
    else process.env[name] = saved[key];
  }
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function context(command: string): Promise<CodeAgentContext> {
  await writeFile(path.join(tmpDir, '.agent', 'hooks.json'), JSON.stringify({ hooks: { PreCompact: [{ command }] } }), 'utf8');
  await grantHookTrust(tmpDir, (await loadUserHooks(tmpDir)).pinned!.digest);
  return {
    root: tmpDir, runId: 'run-pc', projectId: 'proj', sessionId: 'sess-pc', autonomy: 'auto_safe_tools',
    emit: (_event: AgentSSEEvent) => {},
    emitRuntime: async (type: string, payload?: unknown) => {
      if (type === 'context.compacted') compactions += 1;
      if (type === 'hook.notice') notices.push(String((payload as { message?: string }).message));
    },
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    userHooks: await loadUserHooks(tmpDir),
  } as unknown as CodeAgentContext;
}

async function scriptedReads(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) await writeFile(path.join(tmpDir, `module${index}.txt`), `module ${index} ${'lorem ipsum dolor sit amet '.repeat(340)}\n`, 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => {
    call += 1;
    if (call <= count) return turn({ text: `Reading ${call}. ${Array.from({ length: 250 }, (_, note) => `note ${String(note).padStart(4, '0')}, `).join('')}`, toolCalls: [{ id: `r${call}`, name: 'read_file', input: { path: `module${call - 1}.txt` } }] });
    return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Read all modules.' } }] });
  });
}

async function run(ctx: CodeAgentContext): Promise<void> {
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: read them');
  await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60), task: 'read them' });
}

describe('PreCompact hooks in the loop', () => {
  it('run once for each compaction, before the summary is made', async () => {
    await scriptedReads(20);
    // The digest pins every file a command names, so a hook that appends to a file it names changes its own pin and stops running.
    // The path is built inside the command, which names no file.
    const log = path.join(stateDir, 'precompact.log');
    await run(await context(`node -e "require('fs').appendFileSync(process.argv[1] + '/precompact' + '.log', 'ran\\n')" ${JSON.stringify(stateDir)}`.replace(JSON.stringify(stateDir), `"${stateDir}"`)));
    expect(compactions).toBeGreaterThanOrEqual(2);
    const lines = (await readFile(log, 'utf8')).trim().split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(compactions);
    expect(notices).toEqual([]);
  });

  it('leave a notice when they fail, and the compaction still happens', async () => {
    await scriptedReads(20);
    await run(await context('exit 4'));
    expect(compactions).toBeGreaterThanOrEqual(2);
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(notices[0]).toMatch(/PreCompact hook exited with code 4/);
  });

  // A hook that exits 2 holds the first automatic compaction: the thread goes on as it is, and the next compaction goes ahead.
  it('a hook that exits 2 postpones the first automatic compaction once, and the next one goes ahead', async () => {
    await scriptedReads(20);
    await run(await context('exit 2'));
    expect(notices.some((message) => /postponed this compaction once/.test(message))).toBe(true);
    expect(compactions).toBeGreaterThanOrEqual(1);
  });

  // The person's messages and the task list are in the summary already; the journal is the one thing it lacked.
  it('carries the loop journal\'s last rounds through every compaction, once', async () => {
    const now = Date.now();
    await changeJournal('sess-pc', (journal) => {
      const out = recordEntry(journal, { stage: 'Investigate', summary: 'Read 4 files in src/lib' }, () => [], 'r', now);
      if (out.ok) journal.rounds = out.value.journal.rounds;
    });
    await scriptedReads(20);
    await run(await context(`node -e "1"`));
    expect(compactions).toBeGreaterThanOrEqual(2);
    const last = JSON.stringify(mockedTurn.mock.calls.at(-1));
    expect(last.split('Loop journal, 1 round').length - 1).toBe(1);
  });
});
