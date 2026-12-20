// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { InstructionLoader } from '../instructionLoader';
import { grantWorkspaceTrust, instructionHash } from '../workspaceTrust';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Parity build, commands: typing `/explain src.ts` runs the project's command, in a trusted workspace only.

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
  root = await mkdtemp(path.join(process.cwd(), '.tmp-slash-run-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-slash-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  mockedTurn.mockReset();
  mockedTurn.mockResolvedValue(turn({ text: 'ok' }));
  await mkdir(path.join(root, '.codoptic', 'commands'), { recursive: true });
  await writeFile(path.join(root, '.codoptic', 'commands', 'explain.md'), '---\ndescription: Explain a file\n---\nExplain $1 in two sentences. Extra: $ARGUMENTS');
  await writeFile(path.join(root, 'src.ts'), 'export const answer = 42;\n');
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function runAsk(text: string): Promise<{ events: AgentSSEEvent[]; sent: string }> {
  const events: AgentSSEEvent[] = [];
  await new AgentRuntime().run(
    { sessionId: 's1', projectRoot: root, projectName: 'demo', messages: [{ role: 'user', content: text }], mode: 'ask', model: 'test', providerId: 'openai', apiKey: 'test-key', openTabs: [], toolBudget: 5, autonomy: 'auto_safe_tools' } as never,
    (event) => void events.push(event),
  );
  return { events, sent: JSON.stringify(mockedTurn.mock.calls.map((call) => call.slice(1))) };
}

describe('a slash command at run start', () => {
  it('in a trusted workspace the model gets the filled template, and the run records it', async () => {
    await grantWorkspaceTrust(root, instructionHash(await new InstructionLoader().loadProjectInstructions(root)));
    const { events, sent } = await runAsk('/explain src.ts');
    expect(sent).toContain('Explain src.ts in two sentences. Extra: src.ts');
    expect(sent).not.toContain('/explain src.ts');
    const expanded = events.find((event) => event.type === 'structured_event' && event.event.type === 'command.expanded');
    expect(expanded).toBeDefined();
  });

  it('in an untrusted workspace the text goes through as typed, and nothing is expanded', async () => {
    const { events, sent } = await runAsk('/explain src.ts');
    expect(sent).toContain('/explain src.ts');
    expect(sent).not.toContain('Explain src.ts in two sentences. Extra: src.ts');
    expect(events.some((event) => event.type === 'structured_event' && event.event.type === 'command.expanded')).toBe(false);
  });

  it('an ordinary message is untouched', async () => {
    await grantWorkspaceTrust(root, instructionHash(await new InstructionLoader().loadProjectInstructions(root)));
    const { sent } = await runAsk('What does answer do?');
    expect(sent).toContain('What does answer do?');
    expect(sent).not.toContain('Explain src.ts in two sentences. Extra: src.ts');
  });

  it('a skill named after the slash runs as "read this skill and follow it" for the typed task', async () => {
    const skillDir = path.join(root, '.codoptic', 'skills', 'release-notes');
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes from the log\n---\nList the user-visible changes first.\n');
    await grantWorkspaceTrust(root, instructionHash(await new InstructionLoader().loadProjectInstructions(root)));
    const { events, sent } = await runAsk('/release-notes for version 2');
    expect(sent).toContain('Call read_skill with id \\"release-notes\\" first');
    expect(sent).toContain('Task: for version 2');
    const expanded = events.find((event) => event.type === 'structured_event' && event.event.type === 'command.expanded');
    expect(expanded && expanded.type === 'structured_event' ? (expanded.event.payload as { origin?: string }).origin : null).toBe('skill');
  });

  it('a project skill is not callable until the workspace is trusted', async () => {
    const skillDir = path.join(root, '.codoptic', 'skills', 'release-notes');
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes from the log\n---\nList the user-visible changes first.\n');
    const { events, sent } = await runAsk('/release-notes for version 2');
    expect(sent).not.toContain('Call read_skill with id');
    expect(sent).toContain('/release-notes for version 2');
    expect(events.some((event) => event.type === 'structured_event' && event.event.type === 'command.expanded')).toBe(false);
  });
});

