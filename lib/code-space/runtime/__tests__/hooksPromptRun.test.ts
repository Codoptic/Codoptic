// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { loadUserHooks } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

// Parity build, hooks: UserPromptSubmit runs on every prompt, SessionStart on the first prompt of a conversation. What they
// print reaches the model as context for that run; a UserPromptSubmit block ends the run before any model call.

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
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'end_turn', ...partial });

let root: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-run-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-run-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  mockedTurn.mockReset();
  mockedTurn.mockResolvedValue(turn({ text: 'ok' }));
  await mkdir(path.join(root, '.agent'), { recursive: true });
  await writeFile(path.join(root, 'src.ts'), 'export const answer = 42;\n');
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function trustHooks(hooks: unknown) {
  await writeFile(path.join(root, '.agent', 'hooks.json'), JSON.stringify({ hooks }), 'utf8');
  await grantHookTrust(root, (await loadUserHooks(root)).pinned!.digest);
}

async function runAsk(messages: Array<{ role: 'user' | 'assistant'; content: string }>, sessionId = 's1'): Promise<{ events: AgentSSEEvent[]; sent: string }> {
  const events: AgentSSEEvent[] = [];
  await new AgentRuntime().run(
    { sessionId, projectRoot: root, projectName: 'demo', messages, mode: 'ask', model: 'test', providerId: 'openai', apiKey: 'test-key', openTabs: [], toolBudget: 10, autonomy: 'auto_safe_tools', attachments: [] },
    (event) => void events.push(event),
  );
  return { events, sent: JSON.stringify(mockedTurn.mock.calls.map((call) => call.slice(1))) };
}

const runtimeEvents = (events: AgentSSEEvent[], type: string) => events.filter((event) => event.type === 'structured_event' && event.event.type === type);

describe('UserPromptSubmit and SessionStart at run start', () => {
  it('adds what the hooks print to the task, from SessionStart on the first prompt and UserPromptSubmit on every one', async () => {
    // The commands build their output, so it is not also the text of hooks.json that the context lists.
    await trustHooks({ SessionStart: [{ command: `node -e "console.log('branch' + ': main')"` }], UserPromptSubmit: [{ command: `node -e "console.log('ticket' + ': ABC-12')"` }] });
    const first = await runAsk([{ role: 'user', content: 'What does answer do?' }]);
    expect(first.sent).toContain('branch: main');
    expect(first.sent).toContain('ticket: ABC-12');
    expect(first.sent).toContain('What does answer do?');
    mockedTurn.mockClear();
    // A later prompt of a conversation that is not this run's first: UserPromptSubmit again, SessionStart not (a new session id, so the
    // first run's saved thread, which keeps the earlier context as Claude Code's transcript does, is not replayed here).
    const second = await runAsk([
      { role: 'user', content: 'What does answer do?' },
      { role: 'assistant', content: 'It is 42.' },
      { role: 'user', content: 'And in src.ts?' },
    ], 's2');
    expect(second.sent).toContain('ticket: ABC-12');
    expect(second.sent).not.toContain('branch: main');
  });

  it('stops a blocked prompt before any model call, and says why', async () => {
    await trustHooks({ UserPromptSubmit: [{ command: 'echo "change freeze until Monday" >&2; exit 2' }] });
    const { events } = await runAsk([{ role: 'user', content: 'Refactor everything.' }]);
    expect(mockedTurn).not.toHaveBeenCalled();
    expect(runtimeEvents(events, 'hook.prompt_blocked')).toHaveLength(1);
    expect(runtimeEvents(events, 'run.cancelled')).toHaveLength(1);
    const done = events.find((event) => event.type === 'agent_done');
    expect(done && 'summary' in done ? done.summary : '').toMatch(/UserPromptSubmit hook.*change freeze until Monday/);
  });

  it('runs nothing for hooks that were never trusted, and a failing hook only produces a notice', async () => {
    await writeFile(path.join(root, '.agent', 'hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ command: 'echo "leaked context"' }] } }), 'utf8');
    const untrusted = await runAsk([{ role: 'user', content: 'Hi' }]);
    expect(untrusted.sent).not.toContain('leaked context');
    mockedTurn.mockClear();
    await trustHooks({ UserPromptSubmit: [{ command: 'exit 1' }] });
    const failing = await runAsk([{ role: 'user', content: 'Hi' }]);
    expect(mockedTurn).toHaveBeenCalled();
    expect(runtimeEvents(failing.events, 'hook.notice').length).toBeGreaterThan(0);
  });
});
