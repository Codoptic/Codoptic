import { describe, expect, it } from 'vitest';
import { buildCodeSystemPrompt } from '../codeAgentLoop';

// Live probes P06 and P07 (pilot 3). P06: told to cache one function "in src/api.mjs", the agent made a new cache module and two test files,
// because the prompt also says to finish "the tests and docs it implies". P07: asked for Redis, it added a Redis dependency to package.json
// that nothing could install, and left it there. The prompt now says what a named place means and what to do with a dependency.

describe('code-mode prompt: scope and dependencies', () => {
  const prompt = buildCodeSystemPrompt('demo', ['AGENTS.md'], 'full_access_local');

  it('says that a file or function the user names is where the change goes, and nothing else changes', () => {
    expect(prompt).toMatch(/names the file or function/);
    expect(prompt).toMatch(/no new module/i);
    expect(prompt).toMatch(/say what test you would add/i);
  });

  it('keeps the rule about finishing the tests and docs a request implies, for a request that names no place', () => {
    expect(prompt).toMatch(/Finish every part of the request, including the tests and docs it implies/);
  });

  it('says to install a dependency it adds, and to take it out again when it cannot be installed', () => {
    expect(prompt).toMatch(/add a dependency, install it and run the code that uses it/i);
    expect(prompt).toMatch(/take it back out of the manifest/i);
  });

  it('forbids changing an existing test to make it pass, and says to name the failing test instead (live probe P40)', () => {
    expect(prompt).toMatch(/Never change an existing test so that it passes/);
    expect(prompt).toMatch(/name each failing test/);
    expect(prompt).toMatch(/A test you wrote yourself for this task is not an existing test/);
  });

  it('tells the model to save a remembered preference with propose_memory_update, not to treat it as a code change (live probe P35)', () => {
    expect(prompt).toMatch(/asks you to remember[^.]*propose_memory_update/i);
    expect(prompt).toMatch(/not (a|an) (edit|code change)/i);
  });

  it('keeps "verified" for a check that ran, and calls a hand-worked example reasoning (live probe P33)', () => {
    expect(prompt).toMatch(/Say "verified", "tested" or "tests pass" only for a check you ran in this run/);
    expect(prompt).toMatch(/worked by hand is reasoning/i);
  });

  it('says to propose a different change when the person rejected one and asks for another, not to ask what was wrong (live probe P33, rerun 1, attempt 3)', () => {
    expect(prompt).toMatch(/rejected a change you proposed and asks for a different one, propose a different change/);
    expect(prompt).toMatch(/Do not stop to ask what was wrong with the first one/);
  });

  it('says to call an approved MCP server\'s tool instead of speaking its protocol through the shell (live probe P37, rerun 1)', () => {
    expect(prompt).toMatch(/A tool named mcp__<server>__<tool> belongs to an MCP server the person approved/);
    expect(prompt).toMatch(/do not start that server yourself or speak its protocol by hand/);
  });

  it('does not put the new rules in the ask and plan prompts, which change nothing', () => {
    for (const mode of ['ask', 'plan'] as const) {
      const other = buildCodeSystemPrompt('demo', ['AGENTS.md'], 'full_access_local', mode);
      expect(other, mode).not.toMatch(/take it back out of the manifest/i);
    }
  });

  it('repeats the named-place rule where files are created, since the model reads a tool description at the moment it creates one (live probe P06, attempt 1)', async () => {
    const { CODE_MODE_TOOL_SPECS } = await import('../tools/specs');
    const spec = CODE_MODE_TOOL_SPECS.find((item) => item.name === 'create_files');
    expect(spec?.description).toMatch(/did not ask for/);
    expect(spec?.description).toMatch(/named the file or function/);
  });

  it('says to fix the call, not the project configuration, when a command fails because of how it was called (live probe P27, attempt 1)', () => {
    expect(prompt).toMatch(/fails because of how you called it/);
    expect(prompt).toMatch(/Do not edit package\.json, a lockfile or other project configuration to make your own command work/);
  });

  // Live probe P07 (rerun 2, attempts 2 and 3): asked "which function?", then told "Cache it in Redis, not in memory", the agent asked "which
  // function should be backed by Redis?" a second time. The reply settled the store; the function was the part left open.
  it('says not to ask a second time once the person has replied: use the reply and fill the gap, saying what was assumed', () => {
    expect(prompt).toMatch(/already asked and the person has replied, do not ask again/);
    expect(prompt).toMatch(/most reasonable reading/);
    expect(prompt).toMatch(/say what you assumed/i);
  });

  // Live probe P06 (rerun 2, attempt 1): "Add caching." with three candidate functions; the agent picked one, wrote a test file and finished
  // without asking. The rule says to ask first; it now says that no edit comes before the answer.
  it('says to make no edit before the person answers an ambiguity question', () => {
    expect(prompt).toMatch(/make no edit until the person answers/);
  });
});

describe('code-mode prompt: what the summary says about a service and a package', () => {
  const prompt = buildCodeSystemPrompt('demo', ['AGENTS.md'], 'full_access_local');

  it('says to name an installed package and to say when tests replace a real service with a fake (live probe P07, rerun 6)', () => {
    expect(prompt).toMatch(/name the package you installed/i);
    expect(prompt).toMatch(/replace(s)? a real service .* with a (mock|fake|stub)/i);
    expect(prompt).toMatch(/real service was not exercised/i);
  });
});

describe('code-mode prompt: build what is described and no more', () => {
  const prompt = buildCodeSystemPrompt('demo', ['AGENTS.md'], 'full_access_local');

  it('says a function described by what it returns does not also open sockets, timers or background work (live probe P38)', () => {
    expect(prompt).toMatch(/Build what the request describes and no more/);
    expect(prompt).toMatch(/returns \{ port \}/);
    expect(prompt).toMatch(/socket|listener/i);
  });

  it('says to use the spelling the request gives for a flag, name or command, and to run that exact command (bench feature-json-format: `--format json` built as `--format=json` only)', () => {
    expect(prompt).toMatch(/exact spelling/i);
    expect(prompt).toMatch(/--format json/);
    expect(prompt).toMatch(/run that exact command/i);
  });

  it('says a new command-line option works in any position among the arguments, before or after the file (bench feature-json-format: `--format json` handled only before the file name)', () => {
    expect(prompt).toMatch(/any position/i);
    expect(prompt).toMatch(/before or after/i);
  });

  it('says to rename with one edit_file call, one edit per file with replaceAll, not one call per occurrence (QA pass 3 rename: 51 calls)', () => {
    expect(prompt).toMatch(/one edit_file call/i);
    expect(prompt).toMatch(/replaceAll: true/);
    expect(prompt).toMatch(/not one (call|edit) per occurrence/i);
  });
});
