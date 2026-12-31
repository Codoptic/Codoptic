import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ToolSpec } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { isFileAgain, LONG_WRITE_END, LONG_WRITE_START, longWriteEnd, withoutStrayClosers } from '../tools/editTools';

// Re-bench sys7 to sys9: a long spec sent inside one create_files call was cut off at the output limit three or four
// times, about twelve minutes, and none of it arrived (the upstream sends a tool call only once it is complete). With
// more: true the file continues as plain replies, which stream as they are written and survive a cut.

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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-long-write-'));
  vi.mocked(chatTurnWithTools).mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function context(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-long', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

describe('a file written with create_files more: true', () => {
  it('takes the rest from plain replies, keeps the complete lines of a cut reply, and gives the tools back at the end', async () => {
    const requests: Array<{ tools: string[]; last: string }> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n', reason: 'spec', more: true }] } }] }),
      // Cut off mid-line: "## Two, half" is dropped and written again by the next reply.
      turn({ stopReason: 'max_tokens', text: '## One\nThe limit is 2000.\n## Two, ha' }),
      turn({ stopReason: 'end_turn', text: `## Two\nThe cap is 3000.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      requests.push({ tools: (args[2] as ToolSpec[]).map((spec) => spec.name), last: messages.at(-1)?.content ?? '' });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(await readFile(path.join(tmpDir, 'SPEC.md'), 'utf8')).toBe('# Spec\n## One\nThe limit is 2000.\n## Two\nThe cap is 3000.\n');
    expect(requests[1]!.tools).toEqual([]);
    expect(requests[2]!.tools).toEqual([]);
    // This context has no task board, so the board's tools are not offered.
    expect(requests[0]!.tools).toContain('create_files');
    expect(requests[0]!.tools).not.toContain('todo_write');
    expect(requests[2]!.last).toMatch(/That reply reached the length limit; its complete lines were kept\. SPEC\.md now has 3 lines and ends with:\n# Spec\n## One\nThe limit is 2000\./);
    expect(requests[3]!.tools).toContain('create_files');
    expect(requests[3]!.last).toMatch(/^SPEC\.md is written: \d+ characters, 5 lines, over 2 replies\. Your tools are back\./);
    expect(ctx.longWrite).toBeUndefined();
    expect(ctx.ledger.get('SPEC.md')?.afterContent).toContain('The cap is 3000.');
  });

  it('keeps a file as it is until a rewrite of it is ended (re-bench cmp1: 57,000 characters wiped by one call)', async () => {
    const onDisk: string[] = [];
    const replies: AssistantTurn[] = [
      // The project had this file before the run.
      turn({ toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.js' } }] }),
      // A rewrite listed without content: nothing may be lost yet.
      turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'a.js', more: true }] } }] }),
      // A remark with no protocol line is not the file.
      turn({ stopReason: 'end_turn', text: 'Let me write it now.' }),
      turn({ stopReason: 'max_tokens', text: '@@FILE_TEXT@@\nconst b = 2;\nconst c' }),
      turn({ stopReason: 'end_turn', text: `const c = 3;\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c3', name: 'create_files', input: { files: [{ path: 'a.js', content: '', reason: 'a' }] } }] }),
      turn({ stopReason: 'end_turn', text: `const d = 4;\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c4', name: 'attempt_completion', input: { summary: 'Rewrote a.js.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async () => {
      onDisk.push(await readFile(path.join(tmpDir, 'a.js'), 'utf8').catch(() => ''));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    await writeFile(path.join(tmpDir, 'a.js'), 'const a = 1;\n');
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    // Before the reply to the rewrite call, and after the remark, the file is untouched.
    expect(onDisk.slice(2, 4)).toEqual(['const a = 1;\n', 'const a = 1;\n']);
    // The new text takes its place once it is ended, not with its first part.
    expect(onDisk.slice(4, 6)).toEqual(['const a = 1;\n', 'const b = 2;\nconst c = 3;\n']);
    // An empty string for a file that has text is the same request, not a request to empty it.
    expect(onDisk[6]).toBe('const b = 2;\nconst c = 3;\n');
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const d = 4;\n');
  });

  it('adds what comes to a file this run ended, and replaces it only when the file itself comes again (re-bench proof-6: 326 lines lost to "continue")', async () => {
    const lasts: string[] = [];
    const onDisk: string[] = [];
    const first = "import { a } from './a';\n\nexport const LIMIT_OF_ROWS = 10;\n";
    const more = '/* ==== */\nexport function findIssue() {\n  return LIMIT_OF_ROWS;\n}\n';
    const again = "import { a } from './a';\n\nexport const LIMIT_OF_ROWS = 20;\n";
    const ask = (id: string) => turn({ toolCalls: [{ id, name: 'create_files', input: { files: [{ path: 'g.ts', reason: 'Continue g.ts' }] } }] });
    const text = (body: string) => turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\n${body}${LONG_WRITE_END}\n` });
    const replies = [ask('c1'), text(first), ask('c2'), text(more), ask('c3'), text(again), turn({ toolCalls: [{ id: 'c4', name: 'attempt_completion', input: { summary: 'Wrote g.ts.' } }] })];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      lasts.push(JSON.stringify((args[1] as unknown[]).slice(-3)));
      onDisk.push(await readFile(path.join(tmpDir, 'g.ts'), 'utf8').catch(() => ''));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write g.ts');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    // The model has no tools then: it is told where the file ends, and how to write it anew.
    expect(lasts[3]).toContain('g.ts already has 3 lines, and what you send now goes after them.');
    expect(lasts[3]).toContain('To write g.ts anew instead, send the whole file from its first line');
    expect(onDisk[4]).toBe(first + more);
    expect(onDisk[6]).toBe(again);
  });

  it('tells a file sent again from the rest of it', () => {
    const file = "/* ==== */\nimport { one } from './one';\nexport const first = one(1, 2);\nexport const second = one(3, 4);\n";
    expect(isFileAgain('', 'anything')).toBe(true);
    expect(isFileAgain("import x from 'x';\nlet a = 1;\n", "import x from 'x';\nlet b = 2;\n")).toBe(true);
    // A comment rule opens both, and says nothing.
    expect(isFileAgain(file, '/* ==== */\nexport function third() {\n  return first + second;\n}\n')).toBe(false);
    // Another first line, but the same file underneath.
    expect(isFileAgain(file, `// Rows of the table\n${file}export const third = one(5, 6);\n`)).toBe(true);
  });

  it('begins the reply that carries a file, and takes an empty content field as "the text comes next" (fretboard mission 5)', async () => {
    const begun: Array<string | undefined> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', content: '', reason: 'a' }, { path: 'pkg/__init__.py', content: '', reason: 'package' }] } }] }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\n${LONG_WRITE_START}\nconst a = 1;\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote it.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      begun.push((args[3] as { begin?: string }).begin);
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const a = 1;\n');
    expect(await readFile(path.join(tmpDir, 'pkg/__init__.py'), 'utf8')).toBe('');
    expect(begun.slice(0, 3)).toEqual([undefined, `${LONG_WRITE_START}\n`, undefined]);
  });

  it('keeps the tags that close a tool call out of the files around them', async () => {
    const closers = '</parameter>\n</function>\n</tool_call>';
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', reason: 'a' }, { path: 'b.js', reason: 'b' }, { path: 'c.html', reason: 'c' }] } }] }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\nconst a = 1;\n${LONG_WRITE_END}\n${closers}` }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\nconst b = 2;\n${closers}\n${LONG_WRITE_END}\n` }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\n<config>\n<function>\n<parameter>x</parameter>\n</function>\n</config>\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote them.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async () => replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' }));
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js, b.js and c.html');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const a = 1;\n');
    expect(await readFile(path.join(tmpDir, 'b.js'), 'utf8')).toBe('const b = 2;\n');
    expect(await readFile(path.join(tmpDir, 'c.html'), 'utf8')).toBe('<config>\n<function>\n<parameter>x</parameter>\n</function>\n</config>\n');
  });

  it('takes a marked file that comes right after the tools were given back', async () => {
    const remark = (text: string) => turn({ stopReason: 'end_turn', text });
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'src/store.js', reason: 'store' }] } }] }),
      remark('I will write the file now.'), remark('Writing src/store.js.'), remark('Here it comes.'),
      remark(`${LONG_WRITE_START}\nexport const store = [];\n${LONG_WRITE_END}`),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote it.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async () => replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' }));
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the store');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'src/store.js'), 'utf8')).toBe('export const store = [];\n');
  });

  it('keeps short remarks between parts out of the file and gives the tools back after two (re-bench cmp2: 13 remarks in guards.ts)', async () => {
    const offered: string[][] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const a = 1;\n', reason: 'a', more: true }] } }] }),
      turn({ stopReason: 'end_turn', text: 'The file is incomplete. I need to rewrite it.' }),
      turn({ stopReason: 'end_turn', text: 'Let me read the current end of a.js:' }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote a.js.' } }] }),
    ];
    const lasts: string[] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      offered.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      lasts.push((args[1] as Array<{ content: string }>).at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const a = 1;\n');
    expect(offered[2]).toEqual([]);
    expect(offered[3]).toContain('read_file');
    expect(lasts[3]).toMatch(/was never marked finished/);
    expect([...ctx.unfinishedFiles ?? []]).toEqual(['a.js']);
  });

  it('asks for the text inside the call after plain replies brought none, and offers the field for it again (textkit: seven calls, seven minutes, an empty file)', async () => {
    const requests: Array<{ content: boolean; last: string }> = [];
    const omitted = () => turn({ toolCalls: [{ id: `c${Math.random()}`, name: 'create_files', input: { files: [{ path: 'lib/words.js', reason: 'words' }] } }] });
    const replies: AssistantTurn[] = [
      omitted(),
      turn({ stopReason: 'end_turn', text: '.' }),
      turn({ stopReason: 'end_turn', text: 'ok' }),
      omitted(),
      turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'lib/words.js', reason: 'words', content: 'module.exports = {};\n' }] } }] }),
      turn({ toolCalls: [{ id: 'c3', name: 'attempt_completion', input: { summary: 'Wrote it.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string; toolResults?: Array<{ content: string }> }>;
      const spec = (args[2] as ToolSpec[]).find((tool) => tool.name === 'create_files');
      const last = messages.at(-1);
      requests.push({ content: JSON.stringify(spec?.inputSchema ?? {}).includes('"content"'), last: last?.toolResults?.map((item) => item.content).join('\n') || (last?.content ?? '') });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write lib/words.js');
    const ctx = context();
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(requests[0]!.content).toBe(false);
    expect(requests[3]!.last).toContain('send its text in one create_files call, in content');
    expect(requests[3]!.content).toBe(true);
    expect(requests[4]!.last).toContain('Nothing was written. The text of lib/words.js did not arrive as plain replies before');
    expect(await readFile(path.join(tmpDir, 'lib/words.js'), 'utf8')).toBe('module.exports = {};\n');
    expect(requests[5]!.content).toBe(false);
  });

  it('keeps talk of any length out of a script, and still takes unmarked code (goal-long2: remarks of 1,600 characters became the end of a module)', async () => {
    const talk = `My replies keep getting commentary appended. Let me read the file to see what it holds now.\n\n${'Then I will add the rest of the functions, one after another.\n'.repeat(20)}- makeItem\n- module.exports\n`;
    const code = `  return {\n${Array.from({ length: 60 }, (_, i) => `    key${i}: ${i},`).join('\n')}\n  };\n}\nfunction next() {\n`;
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'q.js', content: 'function build() {\n', reason: 'q', more: true }] } }] }),
      turn({ stopReason: 'end_turn', text: talk }),
      // Unfinished code with no mark: open at its end, so it does not parse yet, but it is code.
      turn({ stopReason: 'end_turn', text: code }),
      turn({ stopReason: 'end_turn', text: talk }),
      turn({ stopReason: 'end_turn', text: `}\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote q.js.' } }] }),
    ];
    const notes: string[] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      notes.push((args[1] as Array<{ content: string }>).at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write q.js');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'q.js'), 'utf8')).toBe(`function build() {\n${code}}\n`);
    expect(notes[2]).toMatch(/^Nothing was added: /);
  });

  it('keeps talk out when it ends with the end line, and keeps the file under an opening remark (live probe P07)', async () => {
    const written = async (...texts: string[]) => {
      const replies = [
        turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'q.js', reason: 'q' }] } }] }),
        ...texts.map((text) => turn({ stopReason: 'end_turn', text })),
        turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Done.' } }] }),
      ];
      vi.mocked(chatTurnWithTools).mockImplementation(async () => replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' }));
      const loop = new CodeAgentLoop();
      loop.seed('System contract.', 'Task: write q.js');
      await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
      const file = await readFile(path.join(tmpDir, 'q.js'), 'utf8');
      await rm(path.join(tmpDir, 'q.js'));
      return file;
    };
    const code = 'export const a = 1;\n';
    expect(await written(`The file content is already written from my earlier edit. I need to replace it.\n${LONG_WRITE_END}`, `${LONG_WRITE_START}\n${code}${LONG_WRITE_END}`)).toBe(code);
    expect(await written(`Here is the module:\n\n${code}${LONG_WRITE_END}`)).toBe(code);
    expect(await written(`\`\`\`js\n${code}\`\`\`\n${LONG_WRITE_END}`)).toBe(code);
    expect(await written(`#!/usr/bin/env node\n${code}${LONG_WRITE_END}`)).toBe(`#!/usr/bin/env node\n${code}`);
  });

  it('says a file is still unfinished when the run turns to other files, until it is added to (re-bench cmp5: forgotten for 15 minutes)', async () => {
    const results: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const a = 1;\n', reason: 'a', more: true }] } }] }),
      turn({ stopReason: 'end_turn', text: 'Let me check.' }),
      turn({ stopReason: 'end_turn', text: 'Let me read it.' }),
      turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'b.js', content: 'const b = 2;\n', reason: 'b' }] } }] }),
      turn({ toolCalls: [{ id: 'c3', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const c = 3;\n', reason: 'a', append: true }] } }] }),
      turn({ toolCalls: [{ id: 'c4', name: 'create_files', input: { files: [{ path: 'c.js', content: 'const d = 4;\n', reason: 'c' }] } }] }),
      turn({ toolCalls: [{ id: 'c5', name: 'attempt_completion', input: { summary: 'Done.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      results.push(JSON.stringify((args[1] as unknown[]).at(-1)));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(results[4]).toMatch(/Still unfinished: a\.js/);
    expect(results[6]).not.toMatch(/Still unfinished/);
  });

  it('keeps each file reply as the model wrote it and puts no harness text in the model\'s turn (re-bench sysC6)', async () => {
    // A note in the model's voice ("[Reply 4 to services/score.js: 2,610 characters added.]") was copied by the model as
    // its next reply, 32 times, and each copy went into the file.
    const histories: Array<Array<{ role: string; content: string }>> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const a = 1;\n', reason: 'a', more: true }] } }] }),
      turn({ stopReason: 'max_tokens', text: 'const b = 2;\nconst c = 3;\nconst d' }),
      turn({ stopReason: 'end_turn', text: `const d = 4;\nmodule.exports = { a, b, c, d };\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote a.js.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      histories.push(structuredClone(args[1] as Array<{ role: string; content: string }>));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nmodule.exports = { a, b, c, d };\n');
    const last = histories.at(-1)!;
    const said = last.filter((message) => message.role === 'assistant').map((message) => message.content);
    expect(said).toContain('const b = 2;\nconst c = 3;\nconst d');
    expect(said).toContain(`const d = 4;\nmodule.exports = { a, b, c, d };\n${LONG_WRITE_END}\n`);
    expect(said.join('\n')).not.toMatch(/characters added|\[Reply \d/);
    // Roles alternate: each file reply is followed by exactly one message from the harness.
    const roles = last.map((message) => message.role);
    for (let i = 1; i < roles.length; i += 1) if (roles[i] === 'assistant') expect(roles[i - 1]).not.toBe('assistant');
    expect(last.at(-1)!.content).toMatch(/^a\.js is written: \d+ characters, 5 lines, over 2 replies\. Your tools are back\./);
  });

  it('shows the headings written so far, and names a section a later reply wrote again (re-bench sys15)', async () => {
    const requests: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n', reason: 'spec', more: true }] } }] }),
      turn({ stopReason: 'max_tokens', text: '## 1. Overview\nShort.\n## 2. Backend\nThe cap is 2000.\n' }),
      turn({ stopReason: 'end_turn', text: `## 2. Backend\nThe cap is 3000.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      requests.push(messages.at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(requests[2]).toContain('Its headings so far:\n1: # Spec\n2: ## 1. Overview\n4: ## 2. Backend');
    expect(requests[2]).toContain(`If the file is already complete, reply with only the line ${LONG_WRITE_END}.`);
    expect(requests[3]).toMatch(/SPEC\.md has these headings more than once: ## 2\. Backend \(lines 4, 6\)\./);
  });

  it('adds a path-first reply that goes on from where the file stopped to its end, and replaces it only when the reply starts it again (re-bench sys16)', async () => {
    const requests: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n## 1. System\nOne.\n', reason: 'spec' }] } }] }),
      // A whole create_files call cut off: nothing arrives, and SPEC.md is not empty, so the next reply names its file.
      turn({ stopReason: 'max_tokens', text: 'Writing section 2.' }),
      turn({ stopReason: 'end_turn', text: `SPEC.md\n## 2. Backend\nTwo.\n${LONG_WRITE_END}\n` }),
      turn({ stopReason: 'max_tokens', text: 'Rewriting it.' }),
      turn({ stopReason: 'end_turn', text: `SPEC.md\n# Spec\n## 1. System\nOne, fixed.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      requests.push(messages.at(-1)?.content ?? '');
      const next = replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
      return next;
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    let afterSecond = '';
    const emit = ctx.emitRuntime;
    ctx.emitRuntime = (async (event: string, payload: unknown) => {
      if (event === 'file.long_write' && !afterSecond) afterSecond = await readFile(path.join(tmpDir, 'SPEC.md'), 'utf8');
      return emit(event as never, payload as never);
    }) as typeof ctx.emitRuntime;
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(afterSecond).toBe('# Spec\n## 1. System\nOne.\n## 2. Backend\nTwo.\n');
    expect(await readFile(path.join(tmpDir, 'SPEC.md'), 'utf8')).toBe('# Spec\n## 1. System\nOne, fixed.\n');
  });

  it('holds a reply whose first line is not a path until the model names its file (re-bench sys16)', async () => {
    const requests: Array<{ tools: string[]; last: string }> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n## 1. System\n', reason: 'spec' }] } }] }),
      turn({ stopReason: 'max_tokens', text: 'Writing section 2.' }),
      turn({ stopReason: 'max_tokens', text: '## 2. Backend\nThe cap is 2000.\n## 3. Da' }),
      turn({ stopReason: 'end_turn', text: 'SPEC.md' }),
      turn({ stopReason: 'end_turn', text: `## 3. Data\nFlows.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      requests.push({ tools: (args[2] as ToolSpec[]).map((spec) => spec.name), last: messages.at(-1)?.content ?? '' });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(requests[3]!.last).toMatch(/is not a file path, so it is held \(\d+ characters\) and nothing is written yet\. Reply with only that file's path/);
    expect(requests[3]!.tools).toEqual([]);
    expect(requests[4]!.last).toMatch(/SPEC\.md now has 4 lines and ends with:\n# Spec\n## 1\. System\n## 2\. Backend\nThe cap is 2000\./);
    expect(await readFile(path.join(tmpDir, 'SPEC.md'), 'utf8')).toBe('# Spec\n## 1. System\n## 2. Backend\nThe cap is 2000.\n## 3. Data\nFlows.\n');
  });

  it('offers the background-job tools only beside run_command (re-bench sys15: fact-checkers asked for jobs they never started)', async () => {
    const offered: string[][] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      offered.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      return turn({ toolCalls: [{ id: `c${offered.length}`, name: 'attempt_completion', input: { summary: 'done' } }] });
    });
    const spec = (name: string): ToolSpec => ({ name, description: name, inputSchema: { type: 'object', properties: {} } }) as unknown as ToolSpec;
    for (const names of [['read_file', 'job_output', 'job_kill', 'attempt_completion'], ['read_file', 'run_command', 'job_output', 'attempt_completion']]) {
      const loop = new CodeAgentLoop();
      loop.seed('System contract.', 'Task: check');
      await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false, tools: names.map(spec) });
    }
    expect(offered[0]).toEqual(['read_file', 'attempt_completion']);
    expect(offered[1]).toEqual(['read_file', 'run_command', 'job_output', 'attempt_completion']);
  });

  it('writes files listed without content from plain replies, in order, several in one reply (sysC2)', async () => {
    const requests: Array<{ tools: string[]; last: string }> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', reason: 'a' }, { path: 'lib/b.js', reason: 'b' }, { path: 'c.js', reason: 'c' }] } }] }),
      // a.js whole and lib/b.js begun in one reply, cut off mid-line.
      turn({ stopReason: 'max_tokens', text: `const a = 1;\n${LONG_WRITE_END}\nconst b = 2;\nconst half` }),
      // The model names the next file before its content: the line is not written into it.
      turn({ stopReason: 'end_turn', text: `const bb = 3;\n${LONG_WRITE_END}\nc.js\nconst c = 4;\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote three files.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string; toolResults?: Array<{ content: string }> }>;
      requests.push({ tools: (args[2] as ToolSpec[]).map((spec) => spec.name), last: messages.at(-1)?.toolResults?.[0]?.content ?? messages.at(-1)?.content ?? '' });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write three files');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const a = 1;\n');
    expect(await readFile(path.join(tmpDir, 'lib/b.js'), 'utf8')).toBe('const b = 2;\nconst bb = 3;\n');
    expect(await readFile(path.join(tmpDir, 'c.js'), 'utf8')).toBe('const c = 4;\n');
    expect(requests[1]!.last).toMatch(/a\.js continues in your next replies.*After that line, go straight on with the content of lib\/b\.js, then c\.js/s);
    expect(requests[1]!.tools).toEqual([]);
    expect(requests[2]!.tools).toEqual([]);
    expect(requests[2]!.last).toMatch(/lib\/b\.js now has 1 lines.*Still to follow after it: c\.js\./s);
    expect(requests[3]!.tools).toContain('create_files');
    expect(ctx.longWrite).toBeUndefined();
  });

  // Hard benchmark of 1 January 2027 (plain-3): the model ended the module and began its test, and the test's code was added to the module.
  it('ends the file that is there and starts the next when a reply opens with the end line', async () => {
    const source = "import { a } from './a';\n\nexport const LIMIT = 10;\n";
    const test = "import { it } from 'vitest';\nit('works', () => {});\n";
    const asked: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'g.ts', reason: 'g' }] } }] }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\n${source}${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'g.ts', reason: 'Rebuild g.ts' }, { path: 'g.test.ts', reason: 'Tests' }] } }] }),
      turn({ stopReason: 'end_turn', text: '' }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_END}\n${LONG_WRITE_START}\n${test}${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c3', name: 'attempt_completion', input: { summary: 'Wrote both.' } }] }),
    ];
    const threads: string[] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      asked.push(messages.at(-1)?.content ?? '');
      threads.push(messages.map((message) => `${message.role}:${message.content}`).join('\n---\n'));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write g.ts');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(await readFile(path.join(tmpDir, 'g.ts'), 'utf8')).toBe(source);
    expect(await readFile(path.join(tmpDir, 'g.test.ts'), 'utf8')).toBe(test);
    // An empty reply is told as one: not kept as the model saying the file is finished, and not followed by "continue from there".
    expect(threads[4]).not.toContain(`assistant:${LONG_WRITE_END}`);
    expect(asked[4]).toMatch(/That reply was empty/);
    expect(asked[4]).toContain('To write g.ts anew instead, send the whole file from its first line');
    // And a file that got no new text is not reported as written.
    expect(asked[5]).toMatch(/g\.ts is as it was/);
    expect(asked[5]).not.toMatch(/g\.ts is written/);
  });

  // Hard benchmark of 1 January 2027 (spec-2): the time ran out after the first part of a rewrite, and 290 lines stood where 1,075 had been.
  it('keeps the old file whole until its rewrite is ended, however the rewrite was begun', async () => {
    const old = 'const a = 1;\nconst b = 2;\n';
    for (const begin of [
      [turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'a.js', reason: 'new' }] } }] }), turn({ stopReason: 'max_tokens', text: `${LONG_WRITE_START}\nconst x = 1;\n` })],
      [turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const x = 1;', reason: 'new', more: true }] } }] })],
    ]) {
      await writeFile(path.join(tmpDir, 'a.js'), old);
      const onDisk: string[] = [];
      const told: string[] = [];
      const replies = [
        turn({ toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.js' } }] }),
        ...begin,
        turn({ stopReason: 'max_tokens', text: 'const y = 2;\nconst' }),
        turn({ stopReason: 'end_turn', text: `const z = 3;\n${LONG_WRITE_END}\n` }),
        turn({ toolCalls: [{ id: 'c4', name: 'attempt_completion', input: { summary: 'Rewrote a.js.' } }] }),
      ];
      const steps = replies.length;
      vi.mocked(chatTurnWithTools).mockReset().mockImplementation(async (...args: unknown[]) => {
        onDisk.push(await readFile(path.join(tmpDir, 'a.js'), 'utf8'));
        told.push(JSON.stringify((args[1] as unknown[]).at(-1)));
        return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
      });
      const loop = new CodeAgentLoop();
      loop.seed('System contract.', 'Task: rewrite a.js');
      await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
      expect(onDisk.slice(0, steps - 1)).toEqual(Array(steps - 1).fill(old));
      expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const x = 1;\nconst y = 2;\nconst z = 3;\n');
      expect(told[steps - 2]).toMatch(/The new text of a\.js so far \(it takes the place of the old when you end it\) now has 2 lines/);
      expect(told[steps - 1]).toMatch(/a\.js is written: 39 characters, 3 lines/);
    }
  });

  it('keeps a rewrite that stopped aside, says so, and goes on with it when asked', async () => {
    const old = 'const a = 1;\n';
    await writeFile(path.join(tmpDir, 'a.js'), old);
    const onDisk: string[] = [];
    const told: string[] = [];
    const ask = (id: string) => turn({ toolCalls: [{ id, name: 'create_files', input: { files: [{ path: 'a.js', reason: 'new' }] } }] });
    const replies = [
      turn({ toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.js' } }] }),
      ask('c2'),
      turn({ stopReason: 'max_tokens', text: `${LONG_WRITE_START}\nconst x = 1;\n` }),
      turn({ stopReason: 'end_turn', text: '' }),
      turn({ stopReason: 'end_turn', text: '' }),
      ask('c3'),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\nconst y = 2;\n${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c4', name: 'attempt_completion', input: { summary: 'x' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      onDisk.push(await readFile(path.join(tmpDir, 'a.js'), 'utf8'));
      told.push(JSON.stringify((args[1] as unknown[]).at(-1)));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: rewrite a.js');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(onDisk.slice(0, 7)).toEqual(Array(7).fill(old));
    expect(told[5]).toMatch(/a\.js still holds its old text: its rewrite \(13 characters so far\) was never marked finished/);
    expect(told[6]).toMatch(/a\.js already has 1 lines, and what you send now goes after them/);
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const x = 1;\nconst y = 2;\n');
  });

  it('drops a kept rewrite once the file has changed, so a later one does not start with the old text', async () => {
    await writeFile(path.join(tmpDir, 'a.js'), 'const a = 1;\n');
    const told: string[] = [];
    const ask = (id: string) => turn({ toolCalls: [{ id, name: 'create_files', input: { files: [{ path: 'a.js', reason: 'new' }] } }] });
    const replies = [
      turn({ toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.js' } }] }),
      ask('c2'),
      turn({ stopReason: 'max_tokens', text: `${LONG_WRITE_START}\nconst x = 1;\n` }),
      turn({ stopReason: 'end_turn', text: '' }),
      turn({ stopReason: 'end_turn', text: '' }),
      turn({ toolCalls: [{ id: 'c3', name: 'edit_file', input: { edits: [{ path: 'a.js', search: 'const a = 1;', replace: 'const a = 9;', reason: 'fix' }] } }] }),
      ask('c4'),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\nconst q = 5;\n${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c5', name: 'attempt_completion', input: { summary: 'x' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      told.push(JSON.stringify((args[1] as unknown[]).at(-1)));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: rewrite a.js');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const q = 5;\n');
    expect(told[7]).toMatch(/a\.js changed after its unfinished rewrite was kept aside, so that rewrite \(13 characters\) is dropped/);
  });

  // Root writes into a folder that refuses writes, so the refusal cannot be made there.
  it.skipIf(process.getuid?.() === 0)('says a finished rewrite that could not be written is complete, and writes it on the end line alone', async () => {
    const old = 'const a = 1;\n';
    await writeFile(path.join(tmpDir, 'a.js'), old);
    const told: string[] = [];
    const ask = (id: string) => turn({ toolCalls: [{ id, name: 'create_files', input: { files: [{ path: 'a.js', reason: 'new' }] } }] });
    const replies = [
      turn({ toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.js' } }] }),
      ask('c2'),
      turn({ stopReason: 'max_tokens', text: `${LONG_WRITE_START}\nconst x = 1;\n` }),
      turn({ stopReason: 'end_turn', text: `const y = 2;\n${LONG_WRITE_END}` }),
      ask('c3'),
      turn({ stopReason: 'end_turn', text: LONG_WRITE_END }),
      turn({ toolCalls: [{ id: 'c5', name: 'attempt_completion', input: { summary: 'x' } }] }),
    ];
    let at = 0;
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      told.push(JSON.stringify((args[1] as unknown[]).at(-1)));
      // The folder refuses the last part only; the write goes through once it is put right.
      if (at === 3) await chmod(tmpDir, 0o555);
      if (at === 4) await chmod(tmpDir, 0o755);
      at += 1;
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: rewrite a.js');
    try {
      await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    } finally {
      await chmod(tmpDir, 0o755);
    }
    expect(told[4]).toMatch(/still holds its old text; its new text is complete \(26 characters\) and kept aside/);
    expect(told[4]).not.toMatch(/never marked finished/);
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const x = 1;\nconst y = 2;\n');
  });

  it('keeps the kept rewrite of a file that waits behind another whose write stopped', async () => {
    await writeFile(path.join(tmpDir, 'a.js'), 'const a = 1;\n');
    await writeFile(path.join(tmpDir, 'b.js'), 'const b = 1;\n');
    const empty = () => turn({ stopReason: 'end_turn', text: '' });
    const ask = (id: string, ...paths: string[]) => turn({ toolCalls: [{ id, name: 'create_files', input: { files: paths.map((file) => ({ path: file, reason: 'new' })) } }] });
    const replies = [
      turn({ toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.js' } }, { id: 'c1b', name: 'read_file', input: { path: 'b.js' } }] }),
      ask('c2', 'b.js'),
      turn({ stopReason: 'max_tokens', text: `${LONG_WRITE_START}\nconst x = 1;\n` }),
      empty(), empty(),
      ask('c3', 'a.js', 'b.js'),
      empty(), empty(),
      ask('c4', 'b.js'),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\nconst y = 2;\n${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c5', name: 'attempt_completion', input: { summary: 'x' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async () => replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' }));
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: rewrite both');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(24, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'b.js'), 'utf8')).toBe('const x = 1;\nconst y = 2;\n');
    expect(await readFile(path.join(tmpDir, 'a.js'), 'utf8')).toBe('const a = 1;\n');
  });

  it('gives the tools back after two empty replies', async () => {
    const tools: number[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'g.ts', reason: 'g' }] } }] }),
      turn({ stopReason: 'end_turn', text: '' }),
      turn({ stopReason: 'end_turn', text: '\n' }),
      turn({ toolCalls: [{ id: 'c3', name: 'attempt_completion', input: { summary: 'x' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      tools.push((args[2] as ToolSpec[]).length);
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write g.ts');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(tools.slice(1, 4).map((count) => count > 0)).toEqual([false, false, true]);
  });

  it('asks for no thinking on the replies that continue a file, and only those (sys18: 4,456 tokens, 114 characters)', async () => {
    const thinking: Array<string | undefined> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n', reason: 'spec', more: true }] } }] }),
      turn({ stopReason: 'end_turn', text: `## One\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      thinking.push((args[3] as { thinking?: string } | undefined)?.thinking);
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(thinking).toEqual([undefined, 'off', undefined]);
  });

  it('tells the model where a finished file does not parse, and to fix those lines rather than write it again (re-bench sysC8)', async () => {
    const seen: string[] = [];
    const caps: Array<number | undefined> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'pool.js', reason: 'pool' }] } }] }),
      turn({ stopReason: 'end_turn', text: `const LIMIT = 100;\nAnd now the exports.\nmodule.exports = { LIMIT };\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'edit_file', input: { edits: [{ path: 'pool.js', search: 'And now the exports.\n', replace: '', reason: 'remark' }] } }] }),
      turn({ toolCalls: [{ id: 'c3', name: 'attempt_completion', input: { summary: 'Wrote pool.js.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const last = (args[1] as Array<{ content: string; toolResults?: Array<{ content: string }> }>).at(-1);
      seen.push(last?.toolResults?.[0]?.content || last?.content || '');
      caps.push((args[3] as { maxTokens?: number }).maxTokens);
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = { ...context(), thinking: 'off' as const };
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the pool');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(seen[1]).toContain('Put the line @@FILE_TEXT@@ directly before the first line of the file');
    expect(seen[2]).toContain('It does not parse yet:');
    expect(seen[2]).toContain('line 2: And now the exports.');
    expect(seen[2]).toContain('do not write the whole file again');
    expect(await readFile(path.join(tmpDir, 'pool.js'), 'utf8')).toBe('const LIMIT = 100;\nmodule.exports = { LIMIT };\n');
    // Turns that are not writing the file are kept short; the file's own reply is not.
    expect(caps[0]).toBe(6000);
    expect(caps[1]).toBeGreaterThan(6000);
  });

  it('says nothing about parsing when the finished file parses', async () => {
    const seen: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'ok.js', reason: 'ok' }] } }] }),
      turn({ stopReason: 'end_turn', text: `Let me recall section 20 first.\n@@FILE_TEXT@@\nmodule.exports = 1;\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote ok.js.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      seen.push((args[1] as Array<{ content: string }>).at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write it');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'ok.js'), 'utf8')).toBe('module.exports = 1;\n');
    expect(seen[2]).not.toContain('It does not parse yet');
  });

  it('drops a code fence the model wraps the file in, and takes more: true beside files as well as inside an entry', async () => {
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'notes.md', content: '', reason: 'notes' }], more: true } }] }),
      turn({ stopReason: 'end_turn', text: `\`\`\`markdown\n# Notes\nLine.\n\`\`\`\n${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'done' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async () => replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' }));
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: notes');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 8), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'notes.md'), 'utf8')).toBe('# Notes\nLine.\n');
  });

  it('after a cut-off reply, continues the one empty file the run created, without being asked (re-bench sys11)', async () => {
    const requests: Array<{ tools: string[]; last: string }> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '', reason: 'spec' }] } }] }),
      // The whole spec in one tool call, cut off: nothing of it arrives.
      turn({ stopReason: 'max_tokens', text: 'Writing the spec now.' }),
      turn({ stopReason: 'end_turn', text: `# Spec\nAll of it.\n${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      requests.push({ tools: (args[2] as ToolSpec[]).map((spec) => spec.name), last: messages.at(-1)?.content ?? '' });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    await loop.run(context(), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 10), evidenceGate: false });
    expect(requests[2]!.tools).toEqual([]);
    expect(requests[2]!.last).toMatch(/^Your last reply reached the output limit .* SPEC\.md continues in your next replies/);
    expect(await readFile(path.join(tmpDir, 'SPEC.md'), 'utf8')).toBe('# Spec\nAll of it.\n');
  });

  it('gives the tools back on the end line alone, when the model was writing something else', async () => {
    const requests: Array<{ tools: string[]; last: string }> = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'empty.txt', content: '', reason: 'placeholder' }] } }] }),
      turn({ stopReason: 'max_tokens', text: '' }),
      turn({ stopReason: 'end_turn', text: LONG_WRITE_END }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'done' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ role: string; content: string }>;
      requests.push({ tools: (args[2] as ToolSpec[]).map((spec) => spec.name), last: messages.at(-1)?.content ?? '' });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: other');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 10), evidenceGate: false });
    expect(requests[3]!.tools).toContain('create_files');
    expect(requests[3]!.last).toBe('Nothing was added to empty.txt. Your tools are back.');
    expect(await readFile(path.join(tmpDir, 'empty.txt'), 'utf8')).toBe('');
  });

  it('after a cut-off with no file open, takes the path from the first line of the next reply', async () => {
    const requests: Array<{ tools: string[] }> = [];
    const replies: AssistantTurn[] = [
      turn({ stopReason: 'max_tokens', text: 'Writing the spec.' }),
      turn({ stopReason: 'max_tokens', text: 'docs/SPEC.md\n# Spec\n## One\nhalf a li' }),
      turn({ stopReason: 'end_turn', text: `half a line, whole now.\n${LONG_WRITE_END}` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote docs/SPEC.md.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      requests.push({ tools: (args[2] as ToolSpec[]).map((spec) => spec.name) });
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write the spec');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 10), evidenceGate: false });
    expect(requests[1]!.tools).toEqual([]);
    expect(await readFile(path.join(tmpDir, 'docs/SPEC.md'), 'utf8')).toBe('# Spec\n## One\nhalf a line, whole now.\n');
  });

  it('keeps a held file reply through a remark and a second attempt, and writes it when the file is named in words (re-bench sys19)', async () => {
    const replies: AssistantTurn[] = [
      turn({ stopReason: 'max_tokens', text: '' }),
      turn({ stopReason: 'max_tokens', text: '# Writer spec\n## 1. System\nFirst try.\n## 2. Ba' }),
      turn({ stopReason: 'end_turn', text: 'Should I keep going?' }),
      turn({ stopReason: 'max_tokens', text: '# Writer spec\n## 1. System\nSecond try, longer.\n## 2. Backend\nDone.\n## 3' }),
      turn({ stopReason: 'end_turn', text: 'The file is `docs/SPEC.md`.' }),
      turn({ stopReason: 'end_turn', text: `## 3. Data\nFlows.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'done' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async () => replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' }));
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write docs/SPEC.md');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'docs/SPEC.md'), 'utf8')).toBe('# Writer spec\n## 1. System\nSecond try, longer.\n## 2. Backend\nDone.\n## 3. Data\nFlows.\n');
  });

  it('hands held text to the next file made without content after two replies that neither name it nor write it', async () => {
    const lasts: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ stopReason: 'max_tokens', text: '' }),
      turn({ stopReason: 'max_tokens', text: '# Notes\nLine one.\nLine tw' }),
      turn({ stopReason: 'end_turn', text: 'Hmm.' }),
      turn({ stopReason: 'end_turn', text: 'Thinking.' }),
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'NOTES.md', reason: 'notes' }] } }] }),
      turn({ stopReason: 'end_turn', text: `Line two.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'done' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as Array<{ content: string; toolResults?: Array<{ content: string }> }>;
      lasts.push(messages.at(-1)?.toolResults?.[0]?.content ?? messages.at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: notes');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(lasts[4]).toMatch(/is still not named\. Your tools are back: call create_files with that file's path and no content/);
    expect(lasts[5]).toMatch(/NOTES\.md starts with the held text: \d+ characters, ending with:\n# Notes\nLine one\.\nGo on from there/);
    expect(await readFile(path.join(tmpDir, 'NOTES.md'), 'utf8')).toBe('# Notes\nLine one.\nLine two.\n');
  });

  it('runs a tool call sent while no file is named yet, and drops a held reply that was not a file', async () => {
    const replies: AssistantTurn[] = [
      turn({ stopReason: 'max_tokens', text: '' }),
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.md', content: 'A\n', reason: 'a' }] } }] }),
      turn({ stopReason: 'max_tokens', text: '' }),
      turn({ stopReason: 'end_turn', text: 'I was thinking about the design.\nMore.' }),
      turn({ stopReason: 'end_turn', text: LONG_WRITE_END }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'done' } }] }),
    ];
    const lasts: string[] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      lasts.push((args[1] as Array<{ content: string }>).at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: a');
    await loop.run(context(), { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 10), evidenceGate: false });
    expect(await readFile(path.join(tmpDir, 'a.md'), 'utf8')).toBe('A\n');
    expect(lasts[4]).toMatch(/^The first line of that reply is not a file path, so it is held \(\d+ characters\) and nothing is written yet\./);
    expect(lasts[5]).toBe('The held reply was dropped. Your tools are back.');
  });

  it('shows where a file ends before asking for more of it, since no tool can look (re-bench cmp5: asked to add, the model talked instead)', async () => {
    const seen: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const a = 1;\nconst lastThing = 2;\n', reason: 'a' }] } }] }),
      turn({ toolCalls: [{ id: 'c2', name: 'create_files', input: { files: [{ path: 'a.js', reason: 'the rest', append: true, more: true }] } }] }),
      turn({ stopReason: 'end_turn', text: '@@FILE_TEXT@@\nconst c = 3;\n@@END_OF_FILE@@' }),
      turn({ toolCalls: [{ id: 'c3', name: 'attempt_completion', input: { summary: 'Done.' } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      seen.push(JSON.stringify((args[1] as unknown[]).at(-1)));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write a.js');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(seen[2]).toContain('already has 2 lines');
    expect(seen[2]).toContain('const lastThing = 2;');
    expect(ctx.ledger.get('a.js')?.afterContent ?? ctx.proposedLedger.get('a.js')?.afterContent).toBe('const a = 1;\nconst lastThing = 2;\nconst c = 3;\n');
  });
});

it('ends a file at the mark, not where a sentence mentions it (re-bench nothink-dls-2: the sentence became two files)', () => {
  expect(longWriteEnd('I put `@@FILE_TEXT@@` before content and `@@END_OF_FILE@@` after. Let me write it now.')).toBe(-1);
  expect(longWriteEnd('The file ends with @@END_OF_FILE@@')).toBe(-1);
  expect(longWriteEnd('const a = 1;\n@@END_OF_FILE@@\n')).toBe(13);
  expect(longWriteEnd('@@FILE_TEXT@@\nconst a = 1;@@END_OF_FILE@@')).toBe(26);
  expect(longWriteEnd('@@FILE_TEXT@@\na\n@@END_OF_FILE@@\nb\n@@END_OF_FILE@@')).toBe(16);
  const two = '@@FILE_TEXT@@\nconst a = 1;\n@@END_OF_FILE@@\nNow the tests.\n@@FILE_TEXT@@\ntest();\n@@END_OF_FILE@@';
  expect(two.slice(0, longWriteEnd(two))).toBe('@@FILE_TEXT@@\nconst a = 1;\n');
});

describe('a whole file sent as plain text when none was being written (textkit run of 31 December 2026)', () => {
  it('is held, and goes into the file create_files names without its text', async () => {
    const notes: string[] = [];
    const replies: AssistantTurn[] = [
      turn({ stopReason: 'end_turn', text: `README.md is missing. Let me create it now.\n\n${LONG_WRITE_START}\n# textkit\n\nThree modules.\n${LONG_WRITE_END}\n` }),
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'README.md', reason: 'documentation' }] } }] }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Created README.md.', success: true, completedOriginalRequest: true } }] }),
    ];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      notes.push((args[1] as Array<{ content: string }>).at(-1)?.content ?? '');
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: document the library');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });
    expect(notes[1]).toMatch(/Nothing was saved.*Call create_files now/s);
    expect(await readFile(path.join(tmpDir, 'README.md'), 'utf8')).toBe('# textkit\n\nThree modules.\n');
  });
});

describe('tool-call closing tags that nothing opened (re-bench proof-11)', () => {
  it('are taken out wherever they stand, and text about tool calls keeps its own', () => {
    expect(withoutStrayClosers('// flush\n</parameter>\n</function>\n</tool_call>\nexport function gate() {}\n', '')).toBe('// flush\nexport function gate() {}\n');
    expect(withoutStrayClosers('</tool_call>\n', 'const a = 1;\n')).toBe('');
    const quoted = 'const sample = `\n<tool_call>\n</tool_call>\n`;\n';
    expect(withoutStrayClosers(quoted, '')).toBe(quoted);
    expect(withoutStrayClosers('</tool_call>\n', quoted)).toBe('</tool_call>\n');
    expect(withoutStrayClosers('<a>\n</parameter>\n</a>\n', '')).toBe('<a>\n</parameter>\n</a>\n');
  });

  it('end the file when a reply is nothing else, and never reach it from the middle of a part', async () => {
    const replies: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'g.ts', content: 'export const a = 1;\n', reason: 'g', more: true }] } }] }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\nexport const b = 2;\n</parameter>\n</function>\n</tool_call>\nexport const c = 3;\n` }),
      turn({ stopReason: 'end_turn', text: `${LONG_WRITE_START}\n</tool_call>\n` }),
      turn({ toolCalls: [{ id: 'c2', name: 'attempt_completion', input: { summary: 'Wrote g.ts.' } }] }),
    ];
    const tools: string[][] = [];
    vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
      tools.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      return replies.shift() ?? turn({ stopReason: 'end_turn', text: 'done' });
    });
    const ctx = context();
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write g.ts');
    await loop.run(ctx, { session: { id: 'freerouter', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 12), evidenceGate: false });

    expect(await readFile(path.join(tmpDir, 'g.ts'), 'utf8')).toBe('export const a = 1;\nexport const b = 2;\nexport const c = 3;\n');
    expect(tools[2]).toEqual([]);
    expect(tools[3]).toContain('attempt_completion');
    expect(ctx.longWrite).toBeUndefined();
  });
});
