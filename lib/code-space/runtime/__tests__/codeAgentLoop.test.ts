import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import { TodoBoard } from '../todoBoard';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';
import { WorkTracker } from '../workTracker';
import { createImplementationContract } from '../implementationContract';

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

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-code-loop-'));
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

function makeContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

describe('CodeAgentLoop', () => {
  it('drives read → edit → complete, applies the edit to disk, and writes no workspace markdown', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({ text: 'Reading the file.', toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'src.ts' } }] }))
      .mockResolvedValueOnce(turn({
        text: 'Updating the constant.',
        toolCalls: [{
          id: 't2',
          name: 'edit_file',
          input: { edits: [{ path: 'src.ts', search: 'export const answer = 1;', replace: 'export const answer = 42;', reason: 'bump' }] },
        }],
      }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't3', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Bumped answer to 42.' } }] }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Change answer to 42 in src.ts');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result.completed).toBe(true);
    expect(result.success).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toContain('answer = 42');
    expect(ctx.ledger.get('src.ts')?.afterContent).toContain('answer = 42');
    expect(events.some((event) => event.type === 'file_applied' && event.filePath === 'src.ts')).toBe(true);
    expect(events.some((event) => event.type === 'text_delta' && event.newMessage === true)).toBe(true);
    expect(events.some((event) => event.type === 'agent_reasoning_delta')).toBe(false);

    const recoveryDir = path.join(tmpDir, '.agent', 'recovery');
    await expect(readdir(recoveryDir)).rejects.toThrow();
  });

  it('tells the model once to change approach after eight failed calls in a row, and not when one succeeds', async () => {
    await writeFile(path.join(tmpDir, 'real.ts'), 'export {};\n', 'utf8');
    const missing = (n: number) => turn({ toolCalls: [{ id: `m${n}`, name: 'read_file', input: { path: `gone-${n}.ts` } }] });
    const done = turn({ stopReason: 'end_turn', toolCalls: [{ id: 'end', name: 'attempt_completion', input: { success: false, summary: 'Stopped.' } }] });
    const notes = async (turns: AssistantTurn[]) => {
      mockedTurn.mockReset();
      for (const next of turns) mockedTurn.mockResolvedValueOnce(next);
      const loop = new CodeAgentLoop();
      loop.seed('system', 'Read the files');
      await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(30, 60) });
      return JSON.stringify(mockedTurn.mock.calls.at(-1)).split('tool calls all failed').length - 1;
    };

    expect(await notes([...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(missing), done])).toBe(1);
    const broken = [1, 2, 3, 4].map(missing);
    const success = turn({ toolCalls: [{ id: 'ok', name: 'read_file', input: { path: 'real.ts' } }] });
    expect(await notes([...broken, success, ...[5, 6, 7, 8].map(missing), done])).toBe(0);
  });

  it('runs neither a call with invalid arguments nor a foreign write without its text', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');
    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [
          { id: 't1', name: 'edit_file', input: {}, invalidArguments: 'Unexpected token h (near: "search":"say "hi)' },
          { id: 't2', name: 'write', input: { path: 'src.ts' } },
        ],
      }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't3', name: 'attempt_completion', input: { success: false, summary: 'Stopped.' } }] }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Change src.ts');
    await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    const sent = JSON.stringify(mockedTurn.mock.calls.at(-1));
    expect(sent).toContain('were not valid JSON, so nothing was done');
    expect(sent).toContain('(the file was not written)');
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('export const answer = 1;\n');
  });

  it('returns an honest failure and writes no file when the model cannot finish', async () => {
    mockedTurn.mockResolvedValueOnce(turn({
      stopReason: 'end_turn',
      toolCalls: [{ id: 't1', name: 'attempt_completion', input: { success: false, summary: 'The required module does not exist; cannot proceed.' } }],
    }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Do something impossible');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result.completed).toBe(true);
    expect(result.success).toBe(false);
    expect(ctx.ledger.size).toBe(0);
    expect(events.some((event) => event.type === 'file_applied')).toBe(false);
    await expect(readdir(path.join(tmpDir, '.agent'))).rejects.toThrow();
  });

  it('questions a successful completion that changed no files', async () => {
    mockedTurn
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't1', name: 'attempt_completion', input: { success: true, summary: 'Done.' } }],
      }))
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: false, summary: 'No matching target file was found.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Change missing.ts');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result.completed).toBe(true);
    expect(result.success).toBe(false);
    expect(loop.messages.some((message) => message.role === 'tool' && message.toolResults?.some((entry) => entry.isError && entry.content.includes('No files were changed in this run')))).toBe(true);
  });

  it('accepts a no-edit completion the second time, as the answer to a question', async () => {
    mockedTurn
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't1', name: 'attempt_completion', input: { success: true, summary: 'The retry cap is 2400 ms.' } }],
      }))
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, summary: 'The longest wait is 2400 ms; 5 attempts.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'How long is the longest retry wait?');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result).toMatchObject({ completed: true, success: true, summary: 'The longest wait is 2400 ms; 5 attempts.' });
  });

  it('rejects successful completion after edits until the original request is explicitly checked', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [{
          id: 't1',
          name: 'edit_file',
          input: { edits: [{ path: 'src.ts', search: 'export const answer = 1;', replace: 'export const answer = 2;', reason: 'bump' }] },
        }],
      }))
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, summary: 'Updated answer.' } }],
      }))
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't3', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Updated answer.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Update answer in src.ts and verify the request is complete');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result.completed).toBe(true);
    expect(result.success).toBe(true);
    expect(loop.messages.some((message) => message.role === 'tool' && message.toolResults?.some((entry) => entry.isError && entry.content.includes('completedOriginalRequest=true')))).toBe(true);
  });

  it('allows successful completion after create_files creates a scratch project file', async () => {
    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [{
          id: 't1',
          name: 'create_files',
          input: { files: [{ path: 'src/main.ts', content: 'export const ready = true;\n', reason: 'Create project entrypoint.' }] },
        }],
      }))
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Created project entrypoint.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Create a tiny project from scratch');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result.success).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src/main.ts'), 'utf8')).toBe('export const ready = true;\n');
    expect(ctx.ledger.has('src/main.ts')).toBe(true);
  });

  it('allows successful completion after an untracked directory-only creation', async () => {
    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't1', name: 'create_directory', input: { path: 'scratch/cache', trackInGit: false, reason: 'Create cache directory.' } }],
      }))
      .mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Created cache directory.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Create an empty cache directory');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    expect(result.success).toBe(true);
    expect(ctx.createdDirectories?.has('scratch/cache')).toBe(true);
    expect(ctx.ledger.size).toBe(0);
  });

  it('stops at the hard turn cap without completing', async () => {
    mockedTurn.mockResolvedValue(turn({ toolCalls: [{ id: 'loop', name: 'read_file', input: { path: 'missing.ts' } }] }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Keep reading forever');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 4) });

    expect(result.completed).toBe(false);
    expect(result.stopReason).toBe('turns_exhausted');
  });

  it('holds attempt_completion while a file it wrote does not parse, and completes after a corrected edit', async () => {
    await writeFile(path.join(tmpDir, 'config.py'), ['class Config:', '    def __init__(self):', '        self.value = 1', ''].join('\n'), 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [{
          id: 't1',
          name: 'edit_file',
          input: {
            edits: [{
              path: 'config.py',
              search: '        self.value = 1',
              replace: '    def broken(self):\n        pass\n        self.value = 1',
              reason: 'bad indent',
            }],
          },
        }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: false, summary: 'The edit broke config.py.' } }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{
          id: 't3',
          name: 'edit_file',
          input: {
            edits: [{
              path: 'config.py',
              search: '    def broken(self):\n        pass\n        self.value = 1',
              replace: '        self.value = 2',
              reason: 'fix value',
            }],
          },
        }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't4', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Updated config value.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Update config.py value');

    const budget = new ToolBudget(10, 40);
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget });

    expect(result.completed).toBe(true);
    expect(result.success).toBe(true);
    expect(await readFile(path.join(tmpDir, 'config.py'), 'utf8')).toContain('self.value = 2');
    // The failed attempt and the corrected edit both count (audit TL-7).
    expect(budget.mutationsUsed).toBe(2);
    expect(loop.messages.some((message) => message.role === 'tool' && message.toolResults?.some((entry) => entry.isError && entry.content.includes('Cannot complete')))).toBe(true);
  });

  it('replans after a recoverable verification command failure instead of emitting it as final error', async () => {
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { 'verify:career': 'node check.js' } }), 'utf8');
    await writeFile(
      path.join(tmpDir, 'check.js'),
      [
        "const fs = require('node:fs');",
        "const source = fs.readFileSync('src.ts', 'utf8');",
        "if (!source.includes('fixed')) {",
        "  console.error('src.ts:1:1 error prefer-const verification failed');",
        '  process.exit(1);',
        '}',
        "console.log('verification passed');",
        '',
      ].join('\n'),
      'utf8',
    );
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const status = "broken";\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't1', name: 'run_command', input: { command: 'npm', args: ['run', 'verify:career'], reason: 'Verify career flow.' } }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: false, summary: '[failed] npm run verify:career artifactId: artifact:run-1:terminal_log:abc' } }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{
          id: 't3',
          name: 'edit_file',
          input: { edits: [{ path: 'src.ts', search: 'export const status = "broken";', replace: 'export const status = "fixed";', reason: 'Fix verification failure.' }] },
        }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't4', name: 'run_command', input: { command: 'npm', args: ['run', 'verify:career'], reason: 'Re-run verification.' } }],
      }))
      .mockResolvedValueOnce(turn({
        toolCalls: [{ id: 't5', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Fixed verification failure.' } }],
      }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Fix career verification');

    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    const failedCommandEvent = events.find((event) => event.type === 'tool_result' && event.toolCallId === 't1');
    expect(result.success).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toContain('"fixed"');
    expect(failedCommandEvent && failedCommandEvent.type === 'tool_result' ? failedCommandEvent.error : undefined).toBeUndefined();
    expect(events.some((event) => event.type === 'agent_status' && /replanning automatically/i.test(event.status.title))).toBe(true);
    expect(loop.messages.some((message) => message.role === 'tool' && message.toolResults?.some((entry) => entry.isError && entry.content.includes('a validation or verification command failed')))).toBe(true);
    expect(ctx.recoverableFailures?.size ?? 0).toBe(0);
  });

  it('lets a completion through after two refusals when no edit could clear the failure', async () => {
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { verify: 'node check.js' } }), 'utf8');
    await writeFile(path.join(tmpDir, 'check.js'), "console.error('pytest: command not found');\nprocess.exit(1);\n", 'utf8');
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const status = "old";\n', 'utf8');
    const done = (id: string) => turn({ toolCalls: [{ id, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Fixed; the verify script cannot run here.' } }] });
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'edit_file', input: { edits: [{ path: 'src.ts', search: '"old"', replace: '"new"', reason: 'change' }] } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'run_command', input: { command: 'npm', args: ['run', 'verify'], reason: 'verify' } }] }))
      .mockResolvedValueOnce(done('t3'))
      .mockResolvedValueOnce(done('t4'))
      .mockResolvedValueOnce(done('t5'));
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Change status');
    const result = await loop.run(makeContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40), evidenceGate: false });
    const refused = loop.messages.flatMap((m) => m.toolResults ?? []).filter((r) => r.isError && r.content.includes('a validation or verification command failed'));
    expect(refused).toHaveLength(2);
    expect(result.completed).toBe(true);
    expect(result.success).toBe(true);
  });

  it('charges the mutation budget for a failed edit_file attempt, so a retry loop ends (audit TL-7)', async () => {
    await writeFile(path.join(tmpDir, 'a.ts'), 'export const x = 1;\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [{
          id: 't1',
          name: 'edit_file',
          input: { edits: [{ path: 'a.ts', search: 'NONEXISTENT', replace: 'x', reason: 'fail' }] },
        }],
      }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', text: 'Stopped after failed edit.', toolCalls: [] }));

    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Edit a.ts');

    const budget = new ToolBudget(10, 40);
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget });

    expect(budget.mutationsUsed).toBe(1);
  });
});

describe('repeated identical calls', () => {
  it('warns on the third identical read, refuses the fifth and ends the run once stuck', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');
    const read = (id: string) => turn({ toolCalls: [{ id, name: 'read_file', input: { path: 'src.ts' } }] });
    for (let i = 0; i < 12; i += 1) mockedTurn.mockResolvedValueOnce(read(`r${i}`));

    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Look at src.ts');
    const result = await loop.run(makeContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });

    const outputs = events.filter((e) => e.type === 'tool_result').map((e) => String((e as { output?: string }).output));
    expect(outputs[2]).toMatch(/Loop warning/);
    expect(outputs[4]).toMatch(/^Not run: read_file was called with identical input/);
    expect(result.completed).toBe(true);
    expect(result.success).toBe(false);
    expect(result.summary).toMatch(/repeated read_file/);
    expect(result.stopReason).toBe('stuck');
    expect(mockedTurn.mock.calls.length).toBeLessThan(12);
  });
});

describe('rejected tool calls do not block completion', () => {
  it('lets the run finish after a run_command that was refused before it ran', async () => {
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'c1', name: 'run_command', input: { command: 'ls | wc -l', reason: 'count' } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { success: false, summary: 'Nothing to do.' } }] }));
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Count files');
    const result = await loop.run(makeContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Nothing to do.');
    expect(mockedTurn).toHaveBeenCalledTimes(2);
  });
});

describe('compaction safety', () => {
  it('never starts the kept tail with an orphaned tool result and keeps the brief', async () => {
    const { applyLayeredCompact } = await import('../compactionEngine');
    const messages = [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'TASK BRIEF' },
      ...Array.from({ length: 6 }, (_, i) => [
        { role: 'assistant' as const, content: '', toolCalls: [{ id: `c${i}`, name: 'read_file', input: {} }] },
        { role: 'tool' as const, content: '', toolResults: [{ toolCallId: `c${i}`, content: 'x' }] },
      ]).flat(),
      { role: 'assistant' as const, content: '', toolCalls: [{ id: 'z', name: 'read_file', input: {} }] },
      { role: 'tool' as const, content: '', toolResults: [{ toolCallId: 'z', content: 'y' }] },
    ];
    for (const keepTail of [1, 2, 3, 5, 6]) {
      const out = applyLayeredCompact(messages, 'summary', undefined, { keepTail }).messages;
      const firstNonPreamble = out.findIndex((m, i) => i > 0 && m.content !== 'TASK BRIEF' && m.content !== 'summary');
      expect(out[firstNonPreamble]?.role).not.toBe('tool');
      expect(out.some((m) => m.content === 'TASK BRIEF')).toBe(true);
    }
  });

  it('turns a Stop (AbortError from the model call) into stopReason "aborted" instead of throwing', async () => {
    mockedTurn.mockRejectedValueOnce(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
    const ctx = makeContext([]);
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Do work');
    const controller = new AbortController();
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40), signal: controller.signal });
    expect(result).toMatchObject({ completed: false, success: false, stopReason: 'aborted' });
  });

  it('still throws genuine provider failures', async () => {
    mockedTurn.mockRejectedValueOnce(new Error('upstream exploded'));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Do work');
    await expect(loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) })).rejects.toThrow(/upstream exploded/);
  });

  it('runs independent reads of one turn concurrently but reports results in call order', async () => {
    let active = 0;
    let peak = 0;
    const executor = {
      execute: vi.fn(async (call: { id: string; name: string }) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, call.id === 't1' ? 40 : 5));
        active -= 1;
        return { content: `result-${call.id}` };
      }),
    };
    mockedTurn
      .mockResolvedValueOnce(turn({
        toolCalls: [
          { id: 't1', name: 'read_file', input: { path: 'a.ts' } },
          { id: 't2', name: 'read_file', input: { path: 'b.ts' } },
          { id: 't3', name: 'search_text', input: { query: 'x' } },
        ],
      }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't4', name: 'attempt_completion', input: { success: false, summary: 'stop here' } }] }));
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop(executor as never);
    loop.seed('system', 'Look around');
    await loop.run(makeContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
    expect(peak).toBe(3);
    const results = events.filter((event) => event.type === 'tool_result').map((event) => (event as { toolCallId: string }).toolCallId);
    expect(results.slice(0, 3)).toEqual(['t1', 't2', 't3']);
  });

  it('starts helpers sent in one turn together, but not one sent after an edit, nor a read sent after a helper', async () => {
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    const executor = {
      execute: vi.fn(async (call: { id: string; name: string }) => {
        active += 1;
        peak = Math.max(peak, active);
        order.push(`start ${call.id}`);
        await new Promise((resolve) => setTimeout(resolve, 15));
        order.push(`end ${call.id}`);
        active -= 1;
        return { content: `result-${call.id}` };
      }),
    };
    const helper = (id: string) => ({ id, name: 'spawn_subagent', input: { role: 'explorer', task: `look ${id}` } });
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [helper('h1'), helper('h2'), helper('h3'), { id: 'r1', name: 'read_file', input: { path: 'a.ts' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'd1', name: 'create_directory', input: { path: 'x', reason: 'r' } }, helper('h4'), helper('h5')] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'z', name: 'attempt_completion', input: { success: false, summary: 'stop here' } }] }));
    const loop = new CodeAgentLoop(executor as never);
    loop.seed('system', 'Look around');
    await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
    expect(peak).toBe(3);
    expect(order.indexOf('start r1')).toBeGreaterThan(order.indexOf('end h3'));
    expect(order.indexOf('start h4')).toBeGreaterThan(order.indexOf('end d1'));
    expect(executor.execute.mock.calls.filter(([call]) => call.name === 'spawn_subagent')).toHaveLength(5);
  });

  it('ends the run after two turns once the mutation budget is spent, instead of spinning to the turn cap', async () => {
    mockedTurn.mockResolvedValue(turn({
      toolCalls: [{ id: 'e', name: 'edit_file', input: { edits: [{ path: 'a.ts', search: 'x', replace: 'y', reason: 'r' }] } }],
    }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Edit forever');
    const result = await loop.run(makeContext([]), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(0, 200) });
    expect(result.stopReason).toBe('turns_exhausted');
    expect(result.summary).toMatch(/tool budget/i);
    expect(mockedTurn.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('puts the project rules in the first user message before any compaction, once', async () => {
    mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', text: 'done' }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Initial evidence already gathered for you\n--- FILE a.ts (1 lines) ---\nx');
    const opts = { session: { id: 'openai' as const, model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40), constitution: '--- AGENTS.md ---\nNever skip tests.' };
    await loop.run(makeContext([]), opts);
    await loop.continueWith('more', makeContext([]), opts);
    const user = loop.exportThread().find((message) => message.role === 'user')!;
    expect(user.content.startsWith('Repository instructions')).toBe(true);
    expect(user.content.match(/Never skip tests/g)).toHaveLength(1);
  });
});

describe('open todo items stay in front of the model', () => {
  // The loop passes its (growing) message array as the second argument; the last call sees all of it.
  const finalMessages = () => (mockedTurn.mock.calls.at(-1)?.[1] ?? []) as Array<{ role: string; content: string }>;
  const seenUserText = () => finalMessages().filter((m) => m.role === 'user').map((m) => m.content);

  it('states items carried over from an earlier run on the first turn', async () => {
    const board = new TodoBoard('run-1');
    board.write([{ id: 'a', text: 'finish the parser' }]);
    (board as unknown as { carriedOver: number }).carriedOver = 1;
    mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'c', name: 'attempt_completion', input: { success: true, summary: 'done' } }] }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Continue');
    await loop.run({ ...makeContext([]), todoBoard: board }, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
    expect(seenUserText().join('\n')).toMatch(/carried over from the earlier run[\s\S]*finish the parser/);
  });

  it('repeats the list every ten turns while items are open', async () => {
    await writeFile(path.join(tmpDir, 'f.ts'), 'x', 'utf8');
    const board = new TodoBoard('run-1');
    board.write([{ id: 'a', text: 'long task' }]);
    for (let i = 0; i < 22; i += 1) mockedTurn.mockResolvedValueOnce(turn({ toolCalls: [{ id: `l${i}`, name: 'read_file', input: { path: `f${i}.ts` } }] }));
    mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'z', name: 'attempt_completion', input: { success: true, summary: 'done' } }] }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Go');
    await loop.run({ ...makeContext([]), todoBoard: board }, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 80) });
    const reminders = finalMessages().filter((m) => m.role === 'user' && /Reminder of your open task list/.test(m.content));
    expect(reminders.length).toBeGreaterThanOrEqual(2);
  });

  it('adds nothing when every item is done', async () => {
    const board = new TodoBoard('run-1');
    board.write([{ id: 'a', text: 'already finished', done: true }]);
    for (let i = 0; i < 12; i += 1) mockedTurn.mockResolvedValueOnce(turn({ toolCalls: [{ id: `l${i}`, name: 'read_file', input: { path: `g${i}.ts` } }] }));
    mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'z', name: 'attempt_completion', input: { success: true, summary: 'done' } }] }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Go');
    await loop.run({ ...makeContext([]), todoBoard: board }, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 80) });
    expect(seenUserText().some((text) => /task list|carried over/.test(text))).toBe(false);
  });
});

describe('CodeAgentLoop context budget', () => {
  it('fits an oversized short thread to the window without stacking the rules each turn', async () => {
    const sent: number[] = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      sent.push(messages.reduce((sum, message) => sum + message.content.length + (message.toolResults ?? []).reduce((n, r) => n + r.content.length, 0), 0));
      return sent.length === 1
        ? turn({ toolCalls: [{ id: 'r1', name: 'list_files', input: { path: '.' } }] })
        : turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: false, summary: 'stop' } }] });
    });
    const ctx = makeContext([]);
    const loop = new CodeAgentLoop();
    loop.seed('system', `huge brief ${'x'.repeat(1_200_000)}`);
    await loop.run(ctx, { session: { id: 'openai', model: 'gpt-4o', apiKey: '' }, budget: new ToolBudget(10, 40), constitution: 'RULES' });
    expect(sent.length).toBeGreaterThanOrEqual(2);
    for (const chars of sent) expect(chars / 4).toBeLessThan(128_000);
    expect(loop.messages.filter((message) => message.content.startsWith('Constitution (verbatim reload')).length).toBeLessThanOrEqual(1);
  });

  it('answers every tool call of a batch when one throws, so the next turn has no orphan calls (audit CL-9)', async () => {
    mockedTurn.mockResolvedValueOnce(turn({
      stopReason: 'end_turn',
      toolCalls: [
        { id: 'c1', name: 'harness_context', input: {} },
        { id: 'c2', name: 'harness_context', input: {} },
      ],
    }));
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events);
    const emit = ctx.emit;
    ctx.emit = (event) => {
      if (event.type === 'tool_result') throw new Error('emit failed');
      emit(event);
    };
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Look around');
    await expect(loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) })).rejects.toThrow('emit failed');
    const last = loop.messages[loop.messages.length - 1]!;
    expect(last.toolResults?.map((item) => item.toolCallId)).toEqual(['c1', 'c2']);
    expect(last.toolResults?.every((item) => item.isError)).toBe(true);
  });
});

describe('requirement ledger and bug-fix gate in the loop', () => {
  const finalMessages = () => (mockedTurn.mock.calls.at(-1)?.[1] ?? []) as Array<{ role: string; toolResults?: Array<{ content: string }> }>;
  const toolTexts = () => finalMessages().flatMap((message) => (message.toolResults ?? []).map((result) => result.content));
  const finish = () => turn({ stopReason: 'end_turn', toolCalls: [{ id: 'z', name: 'attempt_completion', input: { success: true, summary: 'done' } }] });

  it('holds the first source edit of a declared bug fix once, and says how to go on', async () => {
    const work = await WorkTracker.open(null, 'sess-bug-gate', createImplementationContract('Fix the crash'));
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'd', name: 'declare_work', input: { kind: 'bug_fix', reproduce: 'npm test -- crash' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'e', name: 'edit_file', input: { edits: [{ path: 'src/crash.ts', search: 'a', replace: 'b' }] } }] }))
      .mockResolvedValue(finish());
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Go');
    await loop.run({ ...makeContext([]), work }, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 80) });
    expect(toolTexts().join('\n')).toMatch(/Held once: this is a bug fix[\s\S]*Run `npm test -- crash` and let it fail/);
  });

  // declare_work and the first edit sent in one reply: the calls run in order, so the declaration is in place for the edit.
  it('lets declare_work and the first edit share one reply, with no hold', async () => {
    await writeFile(path.join(tmpDir, 'app.ts'), 'const a = 1;\n');
    const work = await WorkTracker.open(null, 'sess-same-reply', createImplementationContract('Rename a to b'));
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [
        { id: 'd', name: 'declare_work', input: { kind: 'feature', requirements: ['a is renamed to b'] } },
        { id: 'e', name: 'edit_file', input: { edits: [{ path: 'app.ts', search: 'const a', replace: 'const b' }] } },
      ] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 'm', name: 'mark_requirement', input: { id: 'R1', status: 'met', evidence: [{ file: 'app.ts' }] } }] }))
      .mockResolvedValue(turn({ stopReason: 'end_turn', toolCalls: [{ id: 'z', name: 'attempt_completion', input: { success: true, summary: 'done', completedOriginalRequest: true } }] }));
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Go');
    await loop.run({ ...makeContext([]), work }, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 80) });
    expect(toolTexts().join('\n')).not.toMatch(/Held once|declare the work first/);
    expect(await readFile(path.join(tmpDir, 'app.ts'), 'utf8')).toContain('const b = 1');
    // Three replies: the edit with its declaration, the mark, the finish.
    expect(mockedTurn.mock.calls.length).toBe(3);
  });

  it('holds a successful completion while a plan requirement is still open', async () => {
    const work = await WorkTracker.open(null, 'sess-req-gate', createImplementationContract('Add it', '## Acceptance\n- It works.'));
    mockedTurn.mockResolvedValue(finish());
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Go');
    await loop.run({ ...makeContext([]), work }, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 80) });
    expect(toolTexts().join('\n')).toMatch(/Cannot complete yet\. These are still open:\n- R1: It works\./);
  });
});
