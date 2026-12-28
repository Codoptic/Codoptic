import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_EVENTS, loadUserHooks, parseHooksFile, runPromptHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

// Parity build, hooks (Claude Code UserPromptSubmit and SessionStart): a trusted command runs when the person sends a
// prompt and when a conversation begins. What it prints becomes context for that run; exit 2 or a block decision on
// UserPromptSubmit stops the prompt before any model call. A hook that cannot run never holds the run.

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks3-repo-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks3-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  await mkdir(path.join(repo, '.agent'), { recursive: true });
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function trusted(hooks: unknown) {
  await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks }), 'utf8');
  const first = await loadUserHooks(repo);
  await grantHookTrust(repo, first.pinned!.digest);
  return loadUserHooks(repo);
}

const submit = (extra: Record<string, unknown> = {}) => ({ runId: 'r', prompt: 'fix the bug', ...extra });

describe('the two events are known and run', () => {
  it('accepts them and PreCompact in hooks.json and reports none of them as not run', () => {
    expect(HOOK_EVENTS).toEqual(expect.arrayContaining(['UserPromptSubmit', 'SessionStart']));
    const parsed = parseHooksFile(JSON.stringify({ hooks: { UserPromptSubmit: [{ command: 'true' }], SessionStart: [{ command: 'true' }], PreCompact: [{ command: 'true' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });

  it('accepts SubagentStart and SessionEnd and reports neither as not run', () => {
    expect(HOOK_EVENTS).toEqual(expect.arrayContaining(['SubagentStart', 'SessionEnd']));
    const parsed = parseHooksFile(JSON.stringify({ hooks: { SubagentStart: [{ command: 'true' }], SessionEnd: [{ command: 'true' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });
});

describe('SubagentStart', () => {
  it('turns what the command prints into context, and gives it the helper role and the event on stdin', async () => {
    const config = await trusted({ SubagentStart: [{ command: 'node -e "let d=\'\';process.stdin.on(\'data\',c=>d+=c).on(\'end\',()=>{const j=JSON.parse(d);console.log(\'role=\'+j.agent_type+\' event=\'+j.event)})"' }] });
    const result = await runPromptHooks(config, 'SubagentStart', { runId: 'r', root: repo, prompt: 'Inspect src.ts', source: 'explorer' });
    expect(result).toEqual({ block: false, context: 'role=explorer event=SubagentStart' });
  });

  it('cannot stop a helper: exit 2 is a notice, and the helper still starts', async () => {
    const config = await trusted({ SubagentStart: [{ command: 'echo "do not spawn" >&2; exit 2' }] });
    const result = await runPromptHooks(config, 'SubagentStart', { runId: 'r', root: repo, prompt: 'Inspect', source: 'explorer' });
    expect(result.block).toBe(false);
    expect(result.notice).toMatch(/SubagentStart hook exited with code 2/);
  });
});

describe('SessionEnd', () => {
  it('runs for its effect and adds no context', async () => {
    const config = await trusted({ SessionEnd: [{ command: 'echo leftover' }] });
    const result = await runPromptHooks(config, 'SessionEnd', { runId: 'r', root: repo, source: 'other' });
    expect(result).toEqual({ block: false });
  });
});

describe('UserPromptSubmit', () => {
  it('turns what the command prints into context, and gives it the prompt and the event on stdin', async () => {
    const config = await trusted({ UserPromptSubmit: [{ command: 'node -e "let d=\'\';process.stdin.on(\'data\',c=>d+=c).on(\'end\',()=>{const j=JSON.parse(d);console.log(\'prompt=\'+j.prompt+\' event=\'+j.event)})"' }] });
    const result = await runPromptHooks(config, 'UserPromptSubmit', { ...submit(), root: repo });
    expect(result).toEqual({ block: false, context: 'prompt=fix the bug event=UserPromptSubmit' });
  });

  it('blocks on exit 2 with stderr as the reason, and on a JSON block decision', async () => {
    const exit2 = await trusted({ UserPromptSubmit: [{ command: 'echo "no secrets in prompts" >&2; exit 2' }] });
    expect(await runPromptHooks(exit2, 'UserPromptSubmit', { ...submit(), root: repo })).toEqual({ block: true, reason: 'no secrets in prompts' });
    const json = await trusted({ UserPromptSubmit: [{ command: `echo '{"decision":"block","reason":"freeze in effect"}'` }] });
    expect(await runPromptHooks(json, 'UserPromptSubmit', { ...submit(), root: repo })).toEqual({ block: true, reason: 'freeze in effect' });
  });

  it('adds nothing for a quiet hook, and joins the output of several', async () => {
    const quiet = await trusted({ UserPromptSubmit: [{ command: 'true' }] });
    expect(await runPromptHooks(quiet, 'UserPromptSubmit', { ...submit(), root: repo })).toEqual({ block: false });
    const two = await trusted({ UserPromptSubmit: [{ command: 'echo first' }, { command: 'echo second' }] });
    expect((await runPromptHooks(two, 'UserPromptSubmit', { ...submit(), root: repo })).context).toBe('first\nsecond');
  });

  it('does not hold the run when a hook fails or times out: a notice, and the context of the others', async () => {
    const failing = await trusted({ UserPromptSubmit: [{ command: 'exit 1' }, { command: 'echo still here' }] });
    const result = await runPromptHooks(failing, 'UserPromptSubmit', { ...submit(), root: repo });
    expect(result.block).toBe(false);
    expect(result.context).toBe('still here');
    expect(result.notice).toMatch(/UserPromptSubmit hook exited with code 1/);
    const slow = await trusted({ UserPromptSubmit: [{ command: 'sleep 5' }] });
    expect((await runPromptHooks(slow, 'UserPromptSubmit', { ...submit(), root: repo }, { timeoutMs: 300 })).notice).toMatch(/timed out/);
  });

  it('cuts very long output, so a hook cannot fill the prompt', async () => {
    const big = await trusted({ UserPromptSubmit: [{ command: 'node -e "process.stdout.write(\'x\'.repeat(100000))"' }] });
    const result = await runPromptHooks(big, 'UserPromptSubmit', { ...submit(), root: repo });
    expect(result.context!.length).toBeLessThanOrEqual(8_100);
    expect(result.context).toMatch(/cut/);
  });
});

describe('SessionStart', () => {
  it('adds the output as context and cannot block: exit 2 is a notice', async () => {
    const config = await trusted({ SessionStart: [{ command: 'echo "branch: main"' }] });
    expect(await runPromptHooks(config, 'SessionStart', { runId: 'r', source: 'startup', root: repo })).toEqual({ block: false, context: 'branch: main' });
    const exit2 = await trusted({ SessionStart: [{ command: 'echo "not now" >&2; exit 2' }] });
    const result = await runPromptHooks(exit2, 'SessionStart', { runId: 'r', source: 'startup', root: repo });
    expect(result.block).toBe(false);
    expect(result.notice).toMatch(/SessionStart hook.*not now/);
  });
});

describe('PreCompact', () => {
  it('runs for its effect: what it prints is not added as context, and a failure is a notice', async () => {
    const out = path.join(repo, 'precompact.txt');
    const config = await trusted({ PreCompact: [{ command: `echo saved > ${out}; echo "do not add me"` }] });
    const result = await runPromptHooks(config, 'PreCompact', { runId: 'r', source: 'auto', root: repo });
    expect(result).toEqual({ block: false });
    expect(await readFile(out, 'utf8')).toBe('saved\n');
    const failing = await trusted({ PreCompact: [{ command: 'exit 3' }] });
    expect((await runPromptHooks(failing, 'PreCompact', { runId: 'r', source: 'auto', root: repo })).notice).toMatch(/PreCompact hook exited with code 3/);
  });
});

describe('trust', () => {
  it('runs nothing before the file is trusted, and nothing when it changed after', async () => {
    await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ command: 'echo hi' }] } }), 'utf8');
    const untrusted = await loadUserHooks(repo);
    expect(await runPromptHooks(untrusted, 'UserPromptSubmit', { ...submit(), root: repo })).toEqual({ block: false });
    const config = await trusted({ UserPromptSubmit: [{ command: 'echo hi' }] });
    await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ command: 'echo changed' }] } }), 'utf8');
    const result = await runPromptHooks(config, 'UserPromptSubmit', { ...submit(), root: repo });
    expect(result.context).toBeUndefined();
    expect(result.notice).toMatch(/changed after they were trusted/);
  });
});
