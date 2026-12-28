import { describe, expect, it } from 'vitest';
import { buildCodeSystemPrompt } from '../codeAgentLoop';
import { ToolExecutor } from '../toolExecutor';
import { CODE_CORE_TOOL_NAMES, codeModeToolSpecs, formatOnDemandToolCatalog } from '../tools/specs';
import type { CodeAgentContext } from '../tools/context';

describe('lean core tools with on-demand loading', () => {
  it('offers the core set, then adds tools that load_tools loaded', async () => {
    const core = codeModeToolSpecs().map((spec) => spec.name);
    expect(core).toEqual(expect.arrayContaining(['read_file', 'edit_file', 'run_command', 'ask_clarifying_questions', 'load_tools']));
    expect(core).not.toContain('browser_open');
    expect(core.length).toBe(CODE_CORE_TOOL_NAMES.length);

    const ctx = { loadedTools: undefined } as unknown as CodeAgentContext;
    const result = await new ToolExecutor().execute({ id: 'l1', name: 'load_tools', input: { names: ['browser_open', 'git_diff', 'nope'] } }, ctx);
    expect(result.content).toMatch(/Loaded browser_open, git_diff/);
    expect(result.content).toMatch(/Unknown: nope/);
    const asText = await new ToolExecutor().execute({ id: 'l2', name: 'load_tools', input: { names: '["reverse_open", reverse_trace]' } }, ctx);
    expect(asText.content).toMatch(/Loaded reverse_open, reverse_trace/);
    const next = codeModeToolSpecs(ctx.loadedTools).map((spec) => spec.name);
    expect(next).toEqual(expect.arrayContaining(['browser_open', 'git_diff']));
  });

  it('gives the fields of an on-demand tool called before it was loaded, and loads it', async () => {
    const ctx = { root: process.cwd(), loadedTools: undefined, autonomy: 'full_access_local' } as unknown as CodeAgentContext;
    const blind = await new ToolExecutor().execute({ id: 'b1', name: 'reverse_inspect', input: { task: 'overview' } }, ctx);
    expect(blind.isError).toBe(true);
    expect(blind.content).toMatch(/reverse_inspect takes these fields: .*"target"/);
    expect(codeModeToolSpecs(ctx.loadedTools).map((spec) => spec.name)).toContain('reverse_inspect');
    const again = await new ToolExecutor().execute({ id: 'b2', name: 'reverse_inspect', input: { task: 'overview' } }, ctx);
    expect(again.content).not.toMatch(/takes these fields/);
  });

  it('lists every on-demand tool in the prompt, gives one identity, and offers the skill index once', () => {
    const catalog = formatOnDemandToolCatalog();
    expect(catalog).toMatch(/Git and pull requests: .*git_diff/);
    expect(catalog).toMatch(/Git and pull requests: .*worktree_list/);
    expect(catalog).toMatch(/Git and pull requests: .*worktree_create/);
    expect(catalog).toMatch(/Git and pull requests: .*worktree_enter/);
    expect(catalog).toMatch(/Git and pull requests: .*session_move/);
    expect(catalog).toMatch(/session_rename/);
    expect(catalog).toMatch(/knowledge_graph/);
    expect(catalog).toMatch(/edit_notebook/);
    expect(catalog).toMatch(/simulator_screenshot/);
    expect(catalog).toMatch(/- semantic_search: Find the code most relevant to a natural-language question \(e\.g\. /);
    const prompt = buildCodeSystemPrompt('demo', ['AGENTS.md'], 'full_access_local');
    expect(prompt.match(/You are /g)).toHaveLength(1);
    expect(prompt.match(/Skill catalog/g) ?? []).toHaveLength(1);
    expect(prompt).toContain('read_skill');
    expect(prompt).not.toMatch(/v3\.2/);
    expect(prompt).toContain('ask_clarifying_questions');
    expect(prompt).toContain('AGENTS.md');
  });
});
