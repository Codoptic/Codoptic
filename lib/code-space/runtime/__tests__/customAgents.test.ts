// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { agentEditable, agentIndexLines, agentSpawnRequest, parseAgentFile, resolveAgents, saveCustomAgent, scanProjectAgents } from '../customAgents';
import { InstructionLoader } from '../instructionLoader';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext, type LedgerEntry } from '../toolExecutor';
import { buildCodeSystemPrompt } from '../codeAgentLoop';

// Parity build, agents: `.codoptic/agents/<name>.md` defines a named helper (its brief, tools and isolation) that the
// model starts with spawn_subagent {agent}. A repository's agents apply only in a trusted workspace.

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
const finish = () => turn({ stopReason: 'end_turn', toolCalls: [{ id: 'fin', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'done' } }] });

let root: string;
let userRoot: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-agents-'));
  userRoot = await mkdtemp(path.join(process.cwd(), '.tmp-agents-user-'));
  await mkdir(path.join(root, '.codoptic', 'agents'), { recursive: true });
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
});
const put = (name: string, text: string, dir = path.join(root, '.codoptic', 'agents')) => writeFile(path.join(dir, `${name}.md`), text);

describe('parseAgentFile', () => {
  it('reads description, tools, disallowed tools and isolation, and keeps the body as the brief', () => {
    const parsed = parseAgentFile('---\ndescription: Reviews a diff\ntools: read_file, search_text, git_diff\ndisallowed-tools: run_command\nisolation: worktree\n---\nYou review diffs. Be blunt.\n');
    expect(parsed).toEqual({ ok: true, description: 'Reviews a diff', tools: ['read_file', 'search_text', 'git_diff'], disallowedTools: ['run_command'], isolation: 'worktree', brief: 'You review diffs. Be blunt.' });
  });
  it('needs a description and a brief, and refuses an unknown isolation', () => {
    expect(parseAgentFile('---\ntools: read_file\n---\nbrief')).toMatchObject({ ok: false, reason: expect.stringMatching(/description/) });
    expect(parseAgentFile('---\ndescription: x\n---\n   ')).toMatchObject({ ok: false });
    expect(parseAgentFile('---\ndescription: x\nisolation: moon\n---\nbrief')).toMatchObject({ ok: false, reason: expect.stringMatching(/isolation/) });
    expect(parseAgentFile('no frontmatter at all')).toMatchObject({ ok: false });
  });
});

describe('scanning and resolving', () => {
  it('reads valid files, refuses symlinks, and applies project agents only in a trusted workspace', async () => {
    await put('reviewer', '---\ndescription: Reviews\ntools: read_file\n---\nReview.');
    await put('shared', '---\ndescription: Project one\n---\nproject brief', path.join(root, '.codoptic', 'agents'));
    await put('shared', '---\ndescription: User one\n---\nuser brief', userRoot);
    await writeFile(path.join(root, 'outside.md'), '---\ndescription: x\n---\nsecret');
    await symlink(path.join(root, 'outside.md'), path.join(root, '.codoptic', 'agents', 'linked.md'));
    const scan = await scanProjectAgents(root);
    expect(scan.files.map((file) => file.name)).toEqual(['reviewer', 'shared']);
    expect(scan.findings.join('\n')).toMatch(/linked/);
    const untrusted = await resolveAgents({ projectRoot: root, projectTrusted: false, userRoot });
    expect(untrusted.agents.map((agent) => `${agent.name}:${agent.origin}`)).toEqual(['shared:user']);
    const trusted = await resolveAgents({ projectRoot: root, projectTrusted: true, userRoot });
    expect(trusted.agents.map((agent) => `${agent.name}:${agent.origin}`).sort()).toEqual(['reviewer:project', 'shared:project']);
    expect(trusted.findings.join('\n')).toMatch(/shared: user agent is shadowed by the project agent/);
  });

  it('puts agent files in the workspace trust unit', async () => {
    await put('reviewer', '---\ndescription: Reviews\n---\nv1');
    const paths = (await new InstructionLoader().loadProjectInstructions(root)).map((item) => item.path);
    expect(paths).toContain('.codoptic/agents/reviewer.md');
  });
});

describe('what an agent turns into', () => {
  it('is read-only unless its tools include one that writes, and a writing agent always gets a worktree', async () => {
    await put('reader', '---\ndescription: Reads\ntools: read_file, search_text\n---\nRead.');
    await put('writer', '---\ndescription: Writes\ntools: read_file, edit_file\n---\nWrite.');
    await put('open', '---\ndescription: No tool list\n---\nThink.');
    const { agents } = await resolveAgents({ projectRoot: root, projectTrusted: true, userRoot });
    const by = (name: string) => agents.find((agent) => agent.name === name)!;
    expect(agentSpawnRequest(by('reader'), 'look')).toMatchObject({ role: 'explorer', task: 'look', allowedTools: ['read_file', 'search_text'], readOnly: true, brief: 'Read.', agentName: 'reader' });
    expect(agentSpawnRequest(by('writer'), 'fix')).toMatchObject({ role: 'implementer', isolation: 'worktree', readOnly: false, allowedTools: ['read_file', 'edit_file'] });
    expect(agentSpawnRequest(by('open'), 'think')).toMatchObject({ role: 'explorer', readOnly: true });
    expect(agentSpawnRequest(by('open'), 'think').allowedTools).toBeUndefined();
  });

  it('is listed to the model by name and description, and the prompt carries that list', async () => {
    await put('reviewer', '---\ndescription: Reviews a diff for bugs\n---\nReview.');
    const { agents } = await resolveAgents({ projectRoot: root, projectTrusted: true, userRoot });
    expect(agentIndexLines(agents)).toEqual(['- reviewer: Reviews a diff for bugs']);
    const prompt = buildCodeSystemPrompt('demo', [], 'auto_safe_tools', 'code', true, [], [], agentIndexLines(agents));
    expect(prompt).toContain('Custom agents');
    expect(prompt).toContain('- reviewer: Reviews a diff for bugs');
    expect(buildCodeSystemPrompt('demo', [], 'auto_safe_tools', 'code', true, [], [], [])).not.toContain('Custom agents');
  });
});

function parent(overrides: Partial<CodeAgentContext> = {}): CodeAgentContext {
  return {
    root, runId: 'run-ag', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), ...overrides,
  } as unknown as CodeAgentContext;
}

describe('spawn_subagent with an agent', () => {
  it('starts the named agent, and says which agents exist when the name is wrong', async () => {
    await put('reviewer', '---\ndescription: Reviews\ntools: read_file\n---\nReview.');
    const { agents } = await resolveAgents({ projectRoot: root, projectTrusted: true, userRoot });
    const seen: unknown[] = [];
    const ctx = parent({ customAgents: agents, spawnSubagent: async (request) => { seen.push(request); return { role: request.role, summary: 'ok', success: true, toolCalls: 1 }; } });
    const ok = await new ToolExecutor().execute({ id: 'a', name: 'spawn_subagent', input: { agent: 'reviewer', task: 'check the diff' } }, ctx);
    expect(ok.isError).toBeFalsy();
    expect(seen[0]).toMatchObject({ role: 'explorer', task: 'check the diff', brief: 'Review.', allowedTools: ['read_file'] });
    const wrong = await new ToolExecutor().execute({ id: 'b', name: 'spawn_subagent', input: { agent: 'nope', task: 'x' } }, ctx);
    expect(wrong.isError).toBe(true);
    expect(wrong.content).toMatch(/Unknown agent "nope"\. Available: reviewer/);
    // A built-in role given as the agent is that role.
    await new ToolExecutor().execute({ id: 'd', name: 'spawn_subagent', input: { agent: 'explorer', task: 'look' } }, ctx);
    expect(seen[1]).toMatchObject({ role: 'explorer', task: 'look' });
    const neither = await new ToolExecutor().execute({ id: 'c', name: 'spawn_subagent', input: { task: 'x' } }, ctx);
    expect(neither.isError).toBe(true);
    expect(seen).toHaveLength(2);
  });

  it("the runner gives the helper the agent's brief and only its tools", async () => {
    const calls: Array<{ system: string; tools: string[] }> = [];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const messages = (args[1] ?? []) as Array<{ role: string; content: string }>;
      const tools = (args[2] ?? []) as Array<{ name: string }>;
      calls.push({ system: messages.find((m) => m.role === 'system')?.content ?? '', tools: tools.map((tool) => tool.name) });
      return finish();
    });
    await new SubagentRunner(parent(), { id: 'openai', model: 'test', apiKey: '' }, 'demo').spawn({ role: 'explorer', task: 'look', readOnly: true, allowedTools: ['read_file'], brief: 'You are the reviewer. Be blunt.', agentName: 'reviewer' });
    expect(calls[0]?.system).toContain('You are the reviewer. Be blunt.');
    expect(calls[0]?.system).toContain('reviewer');
    expect(calls[0]?.tools.sort()).toEqual(['attempt_completion', 'read_file']);
  });
});

describe('a custom agent can name its model', () => {
  it('carries it to the spawn request and refuses text that is not a model id', () => {
    const parsed = parseAgentFile('---\ndescription: d\nmodel: nvidia/nemotron-3.5:free\n---\nbody');
    expect(parsed).toMatchObject({ ok: true, model: 'nvidia/nemotron-3.5:free' });
    expect(agentSpawnRequest({ name: 'a', origin: 'user', description: 'd', brief: 'b', path: 'p', model: 'x/y' }, 'task').model).toBe('x/y');
    expect(parseAgentFile('---\ndescription: d\nmodel: two words\n---\nbody').ok).toBe(false);
  });
});

describe('saving a named helper', () => {
  it('writes a user helper the resolver can start, and refuses a bad name', async () => {
    const saved = await saveCustomAgent({ name: 'Reviewer', description: 'Reviews a diff', brief: 'Be blunt.', tools: ['read_file'], origin: 'user', userRoot });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(await readFile(saved.path, 'utf8')).toContain('description: Reviews a diff');
    const listed = await resolveAgents({ projectRoot: root, projectTrusted: false, userRoot });
    expect(listed.agents).toContainEqual(expect.objectContaining({ name: 'reviewer', origin: 'user', brief: 'Be blunt.', tools: ['read_file'] }));
    expect(await saveCustomAgent({ name: 'Not Valid', description: 'x', brief: 'y', origin: 'user', userRoot })).toMatchObject({ ok: false });
  });
});

describe('which helpers the person may edit', () => {
  it('allows Codoptic files and refuses Claude files that share the same origin', async () => {
    expect(agentEditable('.codoptic/agents/reviewer.md')).toBe(true);
    expect(agentEditable('~/.codoptic/agents/reviewer.md')).toBe(true);
    expect(agentEditable('.claude/agents/reviewer.md')).toBe(false);
    expect(agentEditable('/tmp/plugin/agents/reviewer.md')).toBe(false);
    await put('ours', '---\ndescription: Ours\n---\nOurs.');
    await mkdir(path.join(root, '.claude', 'agents'), { recursive: true });
    await put('theirs', '---\ndescription: Theirs\n---\nTheirs.', path.join(root, '.claude', 'agents'));
    const listed = await resolveAgents({ projectRoot: root, projectTrusted: true, userRoot });
    const ours = listed.agents.find((agent) => agent.name === 'ours');
    const theirs = listed.agents.find((agent) => agent.name === 'theirs');
    expect(ours?.origin).toBe('project');
    expect(theirs?.origin).toBe('project');
    expect(agentEditable(ours?.path ?? '')).toBe(true);
    expect(agentEditable(theirs?.path ?? '')).toBe(false);
  });
});

