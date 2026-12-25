import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addAllowRule,
  evaluateRules,
  loadRules,
  matchesRule,
  parseRule,
  rulesFile,
  saveRules,
  suggestRuleFor,
  type RuleSet,
} from '../permissionRules';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { takeParkedToolCall, resolveApproval } from '../pendingToolApproval';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Parity audit, Claude Code permission rules: allow, ask and deny rules per project, saved outside the repository.
// Deny wins over ask, ask over allow. A rule matches one tool and, in brackets, one command prefix, file glob or
// domain. A compound shell command is allowed only when every part is allowed, and denied when any part is denied.

const empty = (): RuleSet => ({ allow: [], ask: [], deny: [] });
const ROOT = '/work/project';

describe('rule text', () => {
  it('parses a bare tool name and a tool with a specifier', () => {
    expect(parseRule('run_command')).toEqual({ tool: 'run_command' });
    expect(parseRule('run_command(npm test:*)')).toEqual({ tool: 'run_command', specifier: 'npm test:*' });
    expect(parseRule('Bash(git commit -m "(fix)":*)')).toEqual({ tool: 'Bash', specifier: 'git commit -m "(fix)":*' });
    expect(parseRule('')).toBeNull();
    expect(parseRule('run_command(')).toBeNull();
    expect(parseRule('bad name(x)')).toBeNull();
  });
});

describe('matching a shell command', () => {
  const match = (rule: string, command: string, effect: 'allow' | 'deny' | 'ask' = 'allow') =>
    matchesRule(parseRule(rule)!, effect, 'run_command', { command }, ROOT);

  it('a prefix rule matches the command and its arguments, at a word boundary', () => {
    expect(match('run_command(npm test:*)', 'npm test')).toBe(true);
    expect(match('run_command(npm test:*)', 'npm test -- --watch')).toBe(true);
    expect(match('run_command(npm test:*)', 'npm testing')).toBe(false);
    expect(match('run_command(npm test)', 'npm test --watch')).toBe(false);
    expect(match('Bash(npm test:*)', 'npm test')).toBe(true);
  });

  it('allow needs every part of a compound command to match; deny needs only one', () => {
    expect(match('run_command(npm test:*)', 'npm test && npm publish')).toBe(false);
    expect(match('run_command(npm publish:*)', 'npm test && npm publish', 'deny')).toBe(true);
    expect(match('run_command(npm test:*)', 'npm test | tee out.txt')).toBe(false);
    expect(match('run_command(npm test:*)', 'npm test; npm test')).toBe(true);
  });

  it('a command substitution cannot hide behind an allowed prefix', () => {
    expect(match('run_command(echo:*)', 'echo $(npm publish)')).toBe(false);
    expect(match('run_command(npm publish:*)', 'echo $(npm publish)', 'deny')).toBe(true);
  });

  it('a line that cannot be read is never allowed, but can still be denied by text', () => {
    expect(match('run_command(echo:*)', 'echo "unterminated')).toBe(false);
    expect(match('run_command(echo:*)', 'echo "unterminated', 'deny')).toBe(true);
  });
});

describe('matching files and addresses', () => {
  const file = (rule: string, input: Record<string, unknown>, tool = 'edit_file') => matchesRule(parseRule(rule)!, 'allow', tool, input, ROOT);

  it('globs are relative to the project; a name without a slash matches at any depth', () => {
    expect(file('edit_file(src/**)', { path: 'src/a/b.ts' })).toBe(true);
    expect(file('edit_file(src/**)', { path: 'lib/a.ts' })).toBe(false);
    expect(file('edit_file(*.md)', { path: 'docs/deep/readme.md' })).toBe(true);
    expect(file('edit_file(src/*.ts)', { path: 'src/a/b.ts' })).toBe(false);
    expect(file('edit_file(src/**)', { path: `${ROOT}/src/x.ts` })).toBe(true);
    expect(file('edit_file(src/**)', { path: '../src/x.ts' })).toBe(false);
  });

  it('a call that touches several paths is allowed only when all match', () => {
    expect(file('create_files(src/**)', { files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] }, 'create_files')).toBe(true);
    expect(file('create_files(src/**)', { files: [{ path: 'src/a.ts' }, { path: 'etc/b.ts' }] }, 'create_files')).toBe(false);
  });

  it('domain rules match the host and its subdomains', () => {
    const web = (url: string) => matchesRule(parseRule('fetch_url(domain:example.com)')!, 'allow', 'fetch_url', { url }, ROOT);
    expect(web('https://example.com/a')).toBe(true);
    expect(web('https://docs.example.com/a')).toBe(true);
    expect(web('https://evilexample.com/a')).toBe(false);
    expect(web('https://example.com.other.test/a')).toBe(false);
  });

  it('a bare tool name matches every call of that tool, and the Claude names are accepted', () => {
    expect(matchesRule(parseRule('web_search')!, 'allow', 'web_search', { query: 'x' }, ROOT)).toBe(true);
    expect(matchesRule(parseRule('Edit')!, 'allow', 'edit_file', { path: 'a.ts' }, ROOT)).toBe(true);
    expect(matchesRule(parseRule('Edit')!, 'allow', 'run_command', { command: 'ls' }, ROOT)).toBe(false);
    expect(matchesRule(parseRule('mcp__docs__*')!, 'allow', 'mcp__docs__search', {}, ROOT)).toBe(true);
  });

  it('a specifier on a tool that has none to read never matches', () => {
    expect(matchesRule(parseRule('web_search(anything)')!, 'allow', 'web_search', { query: 'x' }, ROOT)).toBe(false);
  });
});

describe('which rule wins', () => {
  const rules: RuleSet = { allow: ['run_command(npm:*)'], ask: ['run_command(npm publish:*)'], deny: ['run_command(npm publish --access public:*)'] };

  it('deny beats ask beats allow', () => {
    expect(evaluateRules(rules, 'run_command', { command: 'npm publish --access public' }, ROOT)).toMatchObject({ effect: 'deny' });
    expect(evaluateRules(rules, 'run_command', { command: 'npm publish' }, ROOT)).toMatchObject({ effect: 'ask' });
    expect(evaluateRules(rules, 'run_command', { command: 'npm test' }, ROOT)).toMatchObject({ effect: 'allow', rule: 'run_command(npm:*)' });
    expect(evaluateRules(rules, 'run_command', { command: 'ls' }, ROOT)).toBeNull();
  });

  it('an empty set decides nothing', () => {
    expect(evaluateRules(empty(), 'run_command', { command: 'ls' }, ROOT)).toBeNull();
  });
});

describe('the rule offered by "always allow"', () => {
  it('uses a prefix for a project runner script, and the exact command otherwise', () => {
    expect(suggestRuleFor('run_command', { command: 'npm test' }, ROOT)).toBe('run_command(npm test:*)');
    expect(suggestRuleFor('run_command', { command: 'npm run build' }, ROOT)).toBe('run_command(npm run build:*)');
    expect(suggestRuleFor('run_command', { command: 'git status' }, ROOT)).toBe('run_command(git status:*)');
    expect(suggestRuleFor('run_command', { command: 'python3 script.py' }, ROOT)).toBe('run_command(python3 script.py)');
    expect(suggestRuleFor('run_command', { command: 'npm test && npm publish' }, ROOT)).toBe('run_command(npm test && npm publish)');
    expect(suggestRuleFor('edit_file', { path: 'src/a.ts' }, ROOT)).toBe('edit_file(src/a.ts)');
    expect(suggestRuleFor('fetch_url', { url: 'https://docs.example.com/x' }, ROOT)).toBe('fetch_url(domain:docs.example.com)');
    expect(suggestRuleFor('web_search', { query: 'x' }, ROOT)).toBe('web_search');
  });
});

describe('saving rules outside the repository', () => {
  let state: string;
  let project: string;
  const before = process.env.CODOPTIC_STATE_DIR;
  beforeEach(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'rules-state-'));
    project = await mkdtemp(path.join(process.cwd(), '.tmp-rules-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterEach(async () => {
    if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = before;
    await rm(state, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  });

  it('round-trips, drops unreadable and repeated rules, and never writes into the project', async () => {
    await saveRules(project, { allow: ['run_command(npm test:*)', 'bad name(x)', 'run_command(npm test:*)'], ask: [], deny: ['edit_file(.env)'] });
    expect(await loadRules(project)).toEqual({ allow: ['run_command(npm test:*)'], ask: [], deny: ['edit_file(.env)'] });
    expect(await readdir(project)).toEqual([]);
  });

  it('a missing or damaged file means no rules', async () => {
    expect(await loadRules(project)).toEqual(empty());
    await saveRules(project, empty());
    await writeFile(rulesFile(project), 'not json');
    expect(await loadRules(project)).toEqual(empty());
  });

  it('adding an allow rule keeps the others and does not repeat itself', async () => {
    await saveRules(project, { allow: [], ask: ['run_command(npm publish:*)'], deny: [] });
    await addAllowRule(project, 'run_command(npm test:*)');
    await addAllowRule(project, 'run_command(npm test:*)');
    expect(await loadRules(project)).toEqual({ allow: ['run_command(npm test:*)'], ask: ['run_command(npm publish:*)'], deny: [] });
    expect(JSON.parse(await readFile(rulesFile(project), 'utf8')).version).toBe(1);
  });

  it('refuses to save a rule list that is far too large', async () => {
    await expect(saveRules(project, { allow: Array.from({ length: 600 }, (_, i) => `run_command(echo ${i})`), ask: [], deny: [] })).rejects.toThrow(/too many/i);
  });
});

describe('rules in the executor', () => {
  let state: string;
  let project: string;
  const before = process.env.CODOPTIC_STATE_DIR;
  beforeEach(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'rules-exec-'));
    project = await mkdtemp(path.join(process.cwd(), '.tmp-rules-exec-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterEach(async () => {
    if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = before;
    await rm(state, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  });

  function context(autonomy: CodeAgentContext['autonomy']): CodeAgentContext {
    return {
      root: project,
      runId: 'run-rules',
      projectId: 'proj',
      sessionId: 'sess',
      autonomy,
      emit: (_event: AgentSSEEvent) => undefined,
      emitRuntime: async () => {},
      ledger: new Map(),
      proposedFiles: new Set(),
      proposedLedger: new Map(),
      editFailures: new Map(),
      readFiles: new Set(),
      artifacts: new Map(),
      checkpoints: [],
      registry: createDefaultToolRegistry(),
      permission: new PermissionManager(),
      terminal: new TerminalRunner(),
    };
  }

  /** Starts a call, waits for it to park on an approval, rejects it, and reports whether it parked. */
  async function parksThenReject(id: string, command: string, autonomy: CodeAgentContext['autonomy']): Promise<boolean> {
    const pending = new ToolExecutor().execute({ id, name: 'run_command', input: { command } }, context(autonomy));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const parked = takeParkedToolCall(id);
    if (parked) resolveApproval(id, 'rejected');
    await pending.catch(() => undefined);
    return Boolean(parked);
  }

  it('a deny rule stops the call at every autonomy level and says which rule did', async () => {
    await saveRules(project, { allow: [], ask: [], deny: ['run_command(echo blocked:*)'] });
    const result = await new ToolExecutor().execute({ id: 'd1', name: 'run_command', input: { command: 'echo blocked now' } }, context('full_access_local'));
    expect(result.isError).toBe(true);
    expect(result.content).toContain('run_command(echo blocked:*)');
    expect(result.content).toMatch(/permission rule/i);
  });

  it('an allow rule lifts the approval the autonomy level asked for, so the command runs without a prompt', async () => {
    expect(await parksThenReject('a0', 'echo plain', 'approval_required')).toBe(true);
    await saveRules(project, { allow: ['run_command(echo plain:*)'], ask: [], deny: [] });
    const result = await new ToolExecutor().execute({ id: 'a1', name: 'run_command', input: { command: 'echo plain' } }, context('approval_required'));
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain('plain');
  });

  it('an allow rule does not cover a command that also contains one it does not name', async () => {
    await saveRules(project, { allow: ['run_command(echo ok:*)'], ask: [], deny: [] });
    expect(await parksThenReject('a2', 'echo ok && echo other', 'approval_required')).toBe(true);
  });

  it('an ask rule makes even full access ask first', async () => {
    expect(await parksThenReject('k0', 'echo careful', 'full_access_local')).toBe(false);
    await saveRules(project, { allow: [], ask: ['run_command(echo careful:*)'], deny: [] });
    expect(await parksThenReject('k1', 'echo careful', 'full_access_local')).toBe(true);
  });

  it('an allow rule never lifts the shell policy: a change to an instruction file still asks', async () => {
    await saveRules(project, { allow: ['run_command(echo:*)'], ask: [], deny: [] });
    const asked = await parksThenReject('p1', 'echo note >> AGENTS.md', 'auto_safe_tools');
    const created = await stat(path.join(project, 'AGENTS.md')).then(() => true, () => false);
    expect(asked).toBe(true);
    expect(created).toBe(false);
  });
});

describe('"always allow" on the approval card', () => {
  let state: string;
  let project: string;
  const before = process.env.CODOPTIC_STATE_DIR;
  beforeEach(async () => {
    state = await mkdtemp(path.join(os.tmpdir(), 'rules-always-'));
    project = await mkdtemp(path.join(process.cwd(), '.tmp-rules-always-'));
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterEach(async () => {
    if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = before;
    await rm(state, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  });

  function context(autonomy: CodeAgentContext['autonomy'], events: AgentSSEEvent[]): CodeAgentContext {
    return {
      root: project,
      runId: 'run-always',
      projectId: 'proj',
      sessionId: 'sess',
      autonomy,
      emit: (event: AgentSSEEvent) => void events.push(event),
      emitRuntime: async () => {},
      ledger: new Map(),
      proposedFiles: new Set(),
      proposedLedger: new Map(),
      editFailures: new Map(),
      readFiles: new Set(),
      artifacts: new Map(),
      checkpoints: [],
      registry: createDefaultToolRegistry(),
      permission: new PermissionManager(),
      terminal: new TerminalRunner(),
    };
  }

  it('a parked call carries the rule that would be saved, and the server keeps it with the call', async () => {
    const events: AgentSSEEvent[] = [];
    const pending = new ToolExecutor().execute({ id: 's1', name: 'run_command', input: { command: 'npm test' } }, context('approval_required', events));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const parked = takeParkedToolCall('s1');
    expect(parked?.suggestedRule).toBe('run_command(npm test:*)');
    resolveApproval('s1', 'rejected');
    await pending.catch(() => undefined);
  });

  it('no rule is offered where a saved rule could not lift the question (full access never asked)', async () => {
    const events: AgentSSEEvent[] = [];
    await saveRules(project, { allow: [], ask: ['run_command(echo careful:*)'], deny: [] });
    const pending = new ToolExecutor().execute({ id: 's2', name: 'run_command', input: { command: 'echo careful' } }, context('full_access_local', events));
    await new Promise((resolve) => setTimeout(resolve, 120));
    const parked = takeParkedToolCall('s2');
    expect(parked).toBeDefined();
    // The autonomy level itself would not have asked, so "always allow" would not be honest here.
    expect(parked?.suggestedRule).toBeUndefined();
    resolveApproval('s2', 'rejected');
    await pending.catch(() => undefined);
  });
});

describe('the approve route and the rules route', () => {
  const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8');

  it('saves the rule the server recorded at park time, never one from the request body', () => {
    const route = read('app/api/code-space/tool-calls/[toolCallId]/approve/route.ts');
    expect(read('lib/code-space/runtime/answerToolCall.ts')).toContain('addAllowRule(root, parked.suggestedRule)');
    expect(route).toContain("z.enum(['once', 'session', 'always'])");
    expect(route).not.toMatch(/body\.data\.rule/);
  });

  it('the rules route reads the project root from the project record and validates every rule', () => {
    const route = read('app/api/code-space/projects/[projectId]/permissions/route.ts');
    expect(route).toContain('getProject(projectId)');
    expect(route).toContain('parseRule(body.data.rule)');
  });
});
