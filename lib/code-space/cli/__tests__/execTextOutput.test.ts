// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { ExecState, parseExecArgs, runExec, textAnswer, type ExecDeps, EXIT } from '../exec';
import { createInProcessFetch } from '../inProcessFetch';

// V4 point 2: in text output the text while the agent works and its final answer must not run together. The final answer
// is printed once, and a blank line separates it from the text before it when that text says something else.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => false, answered: async () => false }) }));

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'end_turn', ...partial };
}

/** Each scripted turn streams its text as the provider does, then ends with the turn itself. */
function scriptedLive(turns: AssistantTurn[]) {
  const queue = [...turns];
  setLiveTurnForTests(async function* () {
    const next = queue.shift();
    if (!next) throw new Error('scripted turns exhausted');
    if (next.text) yield { type: 'text_delta', delta: next.text };
    yield { type: 'final', turn: next };
  });
}

const dirs: string[] = [];
afterEach(async () => {
  setLiveTurnForTests(null);
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function makeProject(): Promise<string> {
  const dir = await mkdtemp(path.join(process.cwd(), '.tmp-exec-text-'));
  dirs.push(dir);
  await mkdir(path.join(dir, 'src'));
  await writeFile(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n', 'utf8');
  return dir;
}

function execDeps(stdout: string[], stderr: string[]): ExecDeps {
  return {
    fetch: createInProcessFetch(),
    now: Date.now,
    stdout: (text) => void stdout.push(text),
    stderr: (text) => void stderr.push(text),
    headers: () => ({}),
    creds: { providerId: 'openai', apiKey: 'test-key', model: 'test' },
  };
}

async function runText(project: string, prompt: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const parsed = parseExecArgs(['--no-server', '--mode', 'ask', '--cwd', project, prompt], {}, project);
  if (!parsed.ok) throw new Error('error' in parsed ? parsed.error : 'help');
  const code = await runExec(parsed.options, execDeps(stdout, stderr));
  return { code, out: stdout.join(''), err: stderr.join('') };
}

describe('codoptic exec text output: the answer is not run together with the text before it', () => {
  it('prints a one-word answer once, when the model said it while working and again as its answer', async () => {
    const project = await makeProject();
    scriptedLive([turn({ text: 'OK.' })]);
    const { code, out } = await runText(project, 'Just say OK.');
    expect(code).toBe(EXIT.ok);
    expect(out).toBe('OK.\n');
  });

  it('separates text said before the answer from the answer with a blank line', async () => {
    const project = await makeProject();
    scriptedLive([
      turn({ text: 'Checking the file.', toolCalls: [{ id: 'call_read', name: 'read_file', input: { path: 'src/a.ts' } }], stopReason: 'tool_use' }),
      turn({ text: 'The file exports a equal to 1.' }),
    ]);
    const { out } = await runText(project, 'What does src/a.ts export?');
    expect(out).toBe('Checking the file.\n\nThe file exports a equal to 1.\n');
  });
});

describe('codoptic exec text output: a repeated final answer', () => {
  it('is printed once when the same message is streamed again after the text it repeats', () => {
    const state = new ExecState();
    state.consume({ type: 'text_delta', delta: 'OK.', newMessage: true });
    state.consume({ type: 'text_delta', delta: 'OK.', newMessage: true });
    expect(state.text).toBe('OK.OK.');
    expect(textAnswer(state.messages, state.text)).toBe('OK.');
  });

  it('keeps two messages that differ, with a blank line between them', () => {
    const state = new ExecState();
    state.consume({ type: 'text_delta', delta: 'Your dog is called Fern.', newMessage: true });
    state.consume({ type: 'text_delta', delta: 'This is a read-only request: no files were changed.', newMessage: true });
    expect(textAnswer(state.messages, state.text)).toBe('Your dog is called Fern.\n\nThis is a read-only request: no files were changed.');
  });
});
