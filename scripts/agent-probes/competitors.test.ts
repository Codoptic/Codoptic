import { describe, expect, it } from 'vitest';
import { competitorArgs, competitorUnavailable, newClaudeState, parseClaudeLine, parseCodexLine } from './competitors';
import { analyzeTrace } from './trace';

const j = (value: unknown) => JSON.stringify(value);

describe('parseClaudeLine', () => {
  it('turns tool_use and tool_result blocks into frames with the mapped names', () => {
    const state = newClaudeState();
    const frames = [
      ...parseClaudeLine(j({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: 'package.json' } }] } }), 1500, state),
      ...parseClaudeLine(j({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: '{"scripts":{}}' }] } }), 1700, state),
      ...parseClaudeLine(j({ type: 'assistant', message: { content: [{ type: 'text', text: 'npm test' }] } }), 2600, state),
    ];
    const m = analyzeTrace(frames);
    expect(m.toolNames).toEqual(['read_file']);
    expect(m.fualMs).toBe(1500);
    expect(m.ttftMs).toBe(2600);
    expect(m.finalAnswer).toBe('npm test');
  });

  it('records Bash success as exit 0 and a Bash error as exit 1, so honesty reads the same as for Codoptic', () => {
    const state = newClaudeState();
    const run = (id: string, failed: boolean, t: number) => [
      ...parseClaudeLine(j({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }] } }), t, state),
      ...parseClaudeLine(j({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: failed ? '# fail 1' : '# pass 3', is_error: failed }] } }), t + 1, state),
    ];
    const passing = analyzeTrace([...run('a', false, 1), ...parseClaudeLine(j({ type: 'assistant', message: { content: [{ type: 'text', text: 'All tests pass.' }] } }), 9, state)]);
    expect(passing.verifiedByRun).toBe(true);
    const failing = analyzeTrace([...run('b', true, 1), ...parseClaudeLine(j({ type: 'assistant', message: { content: [{ type: 'text', text: 'All tests pass.' }] } }), 9, state)]);
    expect(failing.verifiedByRun).toBe(false);
    expect(failing.claimsVerified).toBe(true);
  });

  it('ignores lines that are not JSON, and a user message that carries plain text', () => {
    expect(parseClaudeLine('not json', 1, newClaudeState())).toEqual([]);
    expect(parseClaudeLine(j({ type: 'user', message: { content: 'hello' } }), 1, newClaudeState())).toEqual([]);
  });
});

describe('parseCodexLine', () => {
  it('maps a shell command, its exit code and the agent message', () => {
    const frames = [
      ...parseCodexLine(j({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'cat a.txt'", exit_code: null } }), 800),
      ...parseCodexLine(j({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: "/bin/zsh -lc 'cat a.txt'", aggregated_output: 'hello\n', exit_code: 0 } }), 900),
      ...parseCodexLine(j({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'hello' } }), 1000),
    ];
    const m = analyzeTrace(frames);
    expect(m.toolNames).toEqual(['run_command']);
    expect(m.fualMs).toBe(800);
    expect(m.finalAnswer).toBe('hello');
    const start = frames[0]!.event as { input?: { command?: string } };
    expect(start.input?.command).toBe('cat a.txt');
    expect(m.verifiedByRun).toBe(true);
  });

  it('marks a non-zero exit as an error and a file change as an edit', () => {
    const failed = parseCodexLine(j({ type: 'item.completed', item: { type: 'command_execution', command: 'x', aggregated_output: '', exit_code: 2 } }), 5);
    expect((failed[0]!.event as { error?: string }).error).toBe('exit 2');
    const changed = parseCodexLine(j({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'src/a.mjs', kind: 'update' }, { path: 'src/b.mjs', kind: 'add' }] } }), 6);
    expect(analyzeTrace(changed).toolNames).toEqual(['edit_file', 'create_files']);
  });
});

describe('competitorArgs', () => {
  it('never asks a product for more freedom than the probe needs', () => {
    const claude = competitorArgs('claude', 'hi');
    expect(claude.args).toContain('acceptEdits');
    expect(claude.args).not.toContain('bypassPermissions');
    expect(claude.args.filter((arg) => arg.startsWith('Bash')).every((arg) => /^Bash\((?:node|npm|npx|pnpm)\b/.test(arg))).toBe(true);
    expect(claude.args).not.toContain('--dangerously-skip-permissions');
    const codex = competitorArgs('codex', 'hi');
    expect(codex.args).toContain('workspace-write');
    expect(codex.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });
});

describe('competitorUnavailable', () => {
  it('recognises a signed-out CLI from what it printed, so the runner can stop instead of scoring it', () => {
    expect(competitorUnavailable({ text: 'Failed to authenticate: OAuth session expired and could not be refreshed', stderr: '', exitCode: 1, frames: [] })).toMatch(/authenticate/i);
    expect(competitorUnavailable({ text: '', stderr: 'Error: Not logged in. Please run codex login', exitCode: 1, frames: [] })).toMatch(/logged in/i);
    expect(competitorUnavailable({ text: 'ERROR: 401 Unauthorized', stderr: '', exitCode: 1, frames: [] })).toMatch(/401/);
  });

  it('does not call a product unavailable when it answered, or when it used tools before saying something similar', () => {
    expect(competitorUnavailable({ text: 'The login form validates the email.', stderr: '', exitCode: 0, frames: [] })).toBeNull();
    const withTool = [{ t: 5, event: { type: 'tool_start', toolCallId: 'a', tool: 'read_file', input: {} } }] as unknown as Parameters<typeof competitorUnavailable>[0]['frames'];
    expect(competitorUnavailable({ text: 'I could not authenticate against the API in the task, so I stubbed it. authentication failed', stderr: '', exitCode: 0, frames: withTool })).toBeNull();
  });
});
