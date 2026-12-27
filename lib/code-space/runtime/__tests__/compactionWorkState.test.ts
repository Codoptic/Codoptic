import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { applyLayeredCompact, buildWorkState, structuredCompactSummary } from '../compactionEngine';

const call = (id: string, name: string, input: Record<string, unknown>): ChatMessage => ({ role: 'assistant', content: '', toolCalls: [{ id, name, input }] });
const result = (id: string, content: string, isError = false): ChatMessage => ({ role: 'tool', content: '', toolResults: [{ toolCallId: id, content, isError }] });

describe('buildWorkState', () => {
  const thread: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Add backorder support' },
    call('1', 'read_file', { path: 'src/inventory.js' }),
    result('1', 'file body'),
    call('2', 'edit_file', { edits: [{ path: 'src/inventory.js', search: 'a', replace: 'b', reason: 'r' }] }),
    result('2', 'applied'),
    call('3', 'run_command', { command: 'npm test' }),
    result('3', 'ok\n6 passing'),
    call('4', 'edit_file', { edits: JSON.stringify([{ path: 'src/orders.js', search: 'a', replace: 'b', reason: 'r' }]) }),
    result('4', 'applied'),
    { role: 'user', content: 'Also keep the API backwards compatible' },
    { role: 'assistant', content: 'Next I will update orders.js callers.' },
  ];

  it('derives edits, verification and user messages from the thread', () => {
    const state = buildWorkState(thread);
    expect(state.editedFiles).toEqual(['src/inventory.js', 'src/orders.js']);
    expect(state.readFiles).toEqual(['src/inventory.js']);
    expect(state.validationPassed).toBe(false);
    expect(state.editsSinceValidation).toBe(1);
    expect(state.userMessages).toEqual(['Also keep the API backwards compatible']);
    expect(state.lastNote).toContain('update orders.js');
  });

  it('records a passing check and clears the since-edit count', () => {
    const state = buildWorkState(thread.slice(0, 8));
    expect(state.validationPassed).toBe(true);
    expect(state.editsSinceValidation).toBe(0);
  });

  it('keeps failures open until the same target or command succeeds', () => {
    const state = buildWorkState([
      { role: 'user', content: 'x' },
      call('1', 'edit_file', { edits: [{ path: 'a.ts', search: 's', replace: 'r', reason: 'r' }] }),
      result('1', 'SEARCH_NOT_FOUND in a.ts', true),
      call('2', 'run_command', { command: 'npm test' }),
      result('2', 'boom\n1 failing', true),
    ]);
    expect(state.openErrors).toHaveLength(2);
    expect(state.editedFiles).toEqual([]);
    const fixed = buildWorkState([
      { role: 'user', content: 'x' },
      call('1', 'edit_file', { edits: [{ path: 'a.ts', search: 's', replace: 'r', reason: 'r' }] }),
      result('1', 'SEARCH_NOT_FOUND', true),
      call('2', 'edit_file', { edits: [{ path: 'a.ts', search: 's2', replace: 'r', reason: 'r' }] }),
      result('2', 'applied'),
    ]);
    expect(fixed.openErrors).toEqual([]);
  });

  it('ignores harness-injected user turns', () => {
    const state = buildWorkState([
      { role: 'user', content: 'brief' },
      { role: 'user', content: 'Constitution (verbatim reload after compact):\nrules', harness: 'reload' },
      { role: 'user', content: 'Compacted working state (constitution reloads after this): old', harness: 'note' },
    ]);
    expect(state.userMessages).toEqual([]);
  });

  it('carries the state through a compaction summary', () => {
    const summary = structuredCompactSummary({ task: 'Add backorder support', workState: buildWorkState(thread) });
    expect(summary).toContain('Edited so far: src/inventory.js, src/orders.js');
    expect(summary).toContain('NOT yet verified: 1 edit(s)');
    expect(summary).toContain('Also keep the API backwards compatible');
    expect(summary).toContain('Where you left off');
    const padded: ChatMessage[] = [...thread, ...thread.slice(2, 8)];
    const compacted = applyLayeredCompact(padded, summary);
    expect(compacted.messages.some((m) => m.content.includes('Edited so far'))).toBe(true);
  });
});

describe('declined actions survive compaction (audit C8)', () => {
  const refusal = (id: string, refused: 'rejected' | 'unanswered'): ChatMessage => ({ role: 'tool', content: '', toolResults: [{ toolCallId: id, content: 'It did not run.', isError: true, refused }] });
  const thread: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Clean up the repo' },
    call('1', 'run_command', { command: 'rm -rf dist coverage' }),
    refusal('1', 'rejected'),
    call('2', 'edit_file', { edits: [{ path: 'src/a.ts', search: 'a', replace: 'b', reason: 'r' }] }),
    refusal('2', 'unanswered'),
    call('3', 'run_command', { command: 'rm -rf dist coverage' }),
    refusal('3', 'rejected'),
  ];

  it('records each refusal once and does not treat it as a failing command', () => {
    const state = buildWorkState(thread);
    expect(state.rejections).toEqual(['run_command rm -rf dist coverage', 'edit_file src/a.ts']);
    expect(state.openErrors).toEqual([]);
    expect(state.commands).toEqual([]);
  });

  it('tells the model not to retry them after the thread is compacted', () => {
    const summary = structuredCompactSummary({ task: 'Clean up the repo', workState: buildWorkState(thread) });
    expect(summary).toContain('Single tool calls the person said no to (only those calls; anything they ask for later is a yes): run_command rm -rf dist coverage; edit_file src/a.ts');
  });
});

// QA pass 9: the second compaction read only the compacted thread and said nothing had been edited or checked.
describe('work state across two compactions', () => {
  it('keeps what the first one summarised away', () => {
    const work = (n: number): ChatMessage[] => [
      call(`e${n}`, 'edit_file', { edits: [{ path: `src/${n}.ts` }] }),
      result(`e${n}`, 'ok'),
    ];
    let thread: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build it' }];
    for (let n = 0; n < 10; n += 1) thread.push(...work(n));
    thread.push(call('t', 'run_command', { command: 'npm test' }), result('t', '10 passed'));
    for (let n = 0; n < 2; n += 1) {
      thread = applyLayeredCompact(thread, `summary ${n}`).messages;
      thread.push(call(`r${n}`, 'read_file', { path: 'a.md' }), result(`r${n}`, 'x'), call(`s${n}`, 'read_file', { path: 'b.md' }), result(`s${n}`, 'y'), call(`u${n}`, 'read_file', { path: 'c.md' }), result(`u${n}`, 'z'), call(`v${n}`, 'read_file', { path: 'd.md' }), result(`v${n}`, 'z'));
    }
    const state = buildWorkState(JSON.parse(JSON.stringify(thread)) as ChatMessage[]);
    expect(state.editedFiles).toHaveLength(10);
    expect(state.validationPassed).toBe(true);
    expect(state.commands.map((item) => item.command)).toEqual(['npm test']);
  });
});

describe('files this run created', () => {
  const thread: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Create src/config.mjs and src/server.mjs' },
    call('1', 'create_files', { files: [{ path: 'src/config.mjs', content: 'export const PORT = 1;\n' }, { path: 'src/server.mjs', content: 'export {};\n' }] }),
    result('1', 'Created 2 files'),
    call('2', 'edit_file', { edits: [{ path: 'src/server.mjs', search: 'export {};', replace: 'export const a = 1;', reason: 'r' }] }),
    result('2', 'applied'),
    call('3', 'create_files', { files: [{ path: 'src/broken.mjs', content: 'x' }] }),
    result('3', 'could not create', true),
  ];

  it('are listed apart from edited files, and a failed create is not listed (live probe P38: a compacted run recreated files that existed)', () => {
    const state = buildWorkState(thread);
    expect(state.createdFiles).toEqual(['src/config.mjs', 'src/server.mjs']);
    expect(state.editedFiles).toEqual(['src/config.mjs', 'src/server.mjs']);
  });

  it('are named in the compact summary as existing files to read and edit, not to create again', () => {
    const summary = structuredCompactSummary({ task: 't', workState: buildWorkState(thread) });
    expect(summary).toMatch(/Created in this run \(they exist now; read one and change it with edit_file, do not create it again\): src\/config\.mjs, src\/server\.mjs/);
  });

  it('adds no line when the run created nothing', () => {
    const summary = structuredCompactSummary({ task: 't', workState: buildWorkState(thread.slice(0, 2)) });
    expect(summary).not.toMatch(/Created in this run/);
  });
});

it('names the tests a run wrote as its own, and failed commands without the scripts typed into them', () => {
  const workState = { ...buildWorkState([]), editedFiles: ['a.ts', 'tests/a.test.ts'], createdFiles: ['a.ts', 'tests/a.test.ts'] };
  const summary = structuredCompactSummary({ task: 'x', failingCommands: [`cat > probe.ts <<'EOF'\n${'line\n'.repeat(2000)}EOF`], workState });
  expect(summary).toContain('are your own, not existing tests');
  expect(summary.length).toBeLessThan(2_000);
  expect(structuredCompactSummary({ task: 'x', workState: { ...workState, createdFiles: ['a.ts'] } })).not.toContain('are your own');
});

describe('a failed test run keeps its failing names and artifact through compaction (F6)', () => {
  it('names the failing tests and the artifact of the output in the open problems', async () => {
    const { buildWorkState } = await import('../compactionEngine');
    const output = '✖ loyalty tier pricing (0.29ms)\n✖ tax rounds (0.1ms)\nℹ tests 3\nℹ fail 2\n\n[output clipped; read full output via read_artifact id=art-42]';
    const state = buildWorkState([
      { role: 'user', content: 'Fix the pricing' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'run_command', input: { command: 'node --test' } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'c1', content: output, isError: true }] },
    ]);
    const open = state.openErrors.join('\n');
    expect(open).toContain('loyalty tier pricing');
    expect(open).toContain('tax rounds');
    expect(open).toContain('art-42');
  });
});
