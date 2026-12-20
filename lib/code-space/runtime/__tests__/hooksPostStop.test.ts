import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadUserHooks, parseHookDecision, runPostToolUseHooks, runPreToolUseHooks, runStopHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

// Parity build, hooks (Claude Code PostToolUse and Stop): a trusted command runs after a tool call and when the agent
// says it is done, and its JSON or exit code can feed a message back to the model or send it back to work.

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks2-repo-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks2-state-'));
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

const post = { runId: 'r', tool: 'edit_file', toolInput: { path: 'a.ts' }, output: 'Edited a.ts', isError: false };
const stop = { runId: 'r', summary: 'All done', success: true, stopHookActive: false };

describe('decision output', () => {
  it('reads a JSON decision from stdout and ignores anything else', () => {
    expect(parseHookDecision('{"decision":"block","reason":"lint failed"}')).toEqual({ decision: 'block', reason: 'lint failed' });
    expect(parseHookDecision('  {"decision":"approve"}\n')).toEqual({ decision: 'approve', reason: undefined });
    expect(parseHookDecision('plain text')).toBeNull();
    expect(parseHookDecision('{"decision":"explode"}')).toBeNull();
    expect(parseHookDecision('{"decision":"block","reason":5}')).toEqual({ decision: 'block', reason: undefined });
    expect(parseHookDecision('')).toBeNull();
  });
});

describe('PostToolUse', () => {
  it('feeds a JSON block reason back, exit 2 stderr back, and nothing for a quiet exit 0', async () => {
    const quiet = await trusted({ PostToolUse: [{ command: 'true' }] });
    expect(await runPostToolUseHooks(quiet, { ...post, root: repo })).toEqual({});
    const json = await trusted({ PostToolUse: [{ command: `echo '{"decision":"block","reason":"lint: 3 errors"}'` }] });
    expect((await runPostToolUseHooks(json, { ...post, root: repo })).feedback).toBe('lint: 3 errors');
    const exit2 = await trusted({ PostToolUse: [{ command: 'echo "types broke" >&2; exit 2' }] });
    expect((await runPostToolUseHooks(exit2, { ...post, root: repo })).feedback).toBe('types broke');
  });

  it('reports a failing hook without blocking, since the tool already ran', async () => {
    const failing = await trusted({ PostToolUse: [{ command: 'exit 1' }] });
    const result = await runPostToolUseHooks(failing, { ...post, root: repo });
    expect(result.feedback).toMatch(/PostToolUse hook exited with code 1; the tool call had already run/);
  });

  it('honours the matcher, gives the hook the tool and its output on stdin, and names the event', async () => {
    const out = path.join(repo, 'seen.json');
    const config = await trusted({ PostToolUse: [{ matcher: 'edit_file|create_files', command: `cat > ${out}; echo "$CODOPTIC_HOOK_EVENT" > ${out}.event` }] });
    expect(await runPostToolUseHooks(config, { ...post, root: repo, tool: 'read_file' })).toEqual({});
    await expect(readFile(out, 'utf8')).rejects.toThrow();
    await runPostToolUseHooks(config, { ...post, root: repo });
    const seen = JSON.parse(await readFile(out, 'utf8'));
    expect(seen).toMatchObject({ event: 'PostToolUse', tool: 'edit_file', input: { path: 'a.ts' }, output: 'Edited a.ts', isError: false, runId: 'r' });
    expect((await readFile(`${out}.event`, 'utf8')).trim()).toBe('PostToolUse');
  });

  it('cuts a large tool output before it reaches the hook', async () => {
    const out = path.join(repo, 'seen.json');
    const config = await trusted({ PostToolUse: [{ command: `cat > ${out}` }] });
    await runPostToolUseHooks(config, { ...post, root: repo, output: 'x'.repeat(200_000) });
    const seen = JSON.parse(await readFile(out, 'utf8'));
    expect(seen.output.length).toBeLessThan(20_000);
    expect(seen.outputTruncated).toBe(true);
  });

  it('does nothing for an untrusted file and does not run a hook changed after trust', async () => {
    await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [{ command: `touch ${repo}/ran` }] } }));
    expect(await runPostToolUseHooks(await loadUserHooks(repo), { ...post, root: repo })).toEqual({});
    const config = await trusted({ PostToolUse: [{ command: `touch ${repo}/ran` }] });
    await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [{ command: `touch ${repo}/ran2` }] } }));
    const result = await runPostToolUseHooks(config, { ...post, root: repo });
    expect(result.feedback).toMatch(/changed after they were trusted/);
    await expect(readFile(path.join(repo, 'ran2'), 'utf8')).rejects.toThrow();
  });

  it('runs every matching hook and joins their messages', async () => {
    const config = await trusted({ PostToolUse: [{ command: 'echo one >&2; exit 2' }, { command: 'echo two >&2; exit 2' }] });
    expect((await runPostToolUseHooks(config, { ...post, root: repo })).feedback).toBe('one\ntwo');
  });
});

describe('Stop', () => {
  it('lets the run finish on a quiet exit 0 and sends it back to work on a JSON block or exit 2', async () => {
    expect(await runStopHooks(await trusted({ Stop: [{ command: 'true' }] }), { ...stop, root: repo })).toEqual({ block: false });
    const json = await trusted({ Stop: [{ command: `echo '{"decision":"block","reason":"tests still fail"}'` }] });
    expect(await runStopHooks(json, { ...stop, root: repo })).toEqual({ block: true, reason: 'tests still fail' });
    const exit2 = await trusted({ Stop: [{ command: 'echo "run the build first" >&2; exit 2' }] });
    expect(await runStopHooks(exit2, { ...stop, root: repo })).toEqual({ block: true, reason: 'run the build first' });
  });

  it('does not trap a run when the hook itself fails or times out', async () => {
    const failing = await trusted({ Stop: [{ command: 'exit 1' }] });
    const result = await runStopHooks(failing, { ...stop, root: repo });
    expect(result.block).toBe(false);
    expect(result.notice).toMatch(/Stop hook exited with code 1/);
    const slow = await trusted({ Stop: [{ command: 'sleep 30' }] });
    const timed = await runStopHooks(slow, { ...stop, root: repo }, { timeoutMs: 300 });
    expect(timed.block).toBe(false);
    expect(timed.notice).toMatch(/timed out/);
  });

  it('tells the hook whether it already sent this run back, so it can avoid a loop', async () => {
    const out = path.join(repo, 'stop.json');
    const config = await trusted({ Stop: [{ command: `cat > ${out}` }] });
    await runStopHooks(config, { ...stop, root: repo, stopHookActive: true });
    expect(JSON.parse(await readFile(out, 'utf8'))).toMatchObject({ event: 'Stop', summary: 'All done', success: true, stopHookActive: true });
  });
});

describe('PreToolUse also reads a JSON decision', () => {
  it('blocks on exit 0 with a block decision, and allows a quiet exit 0', async () => {
    const config = await trusted({ PreToolUse: [{ command: `echo '{"decision":"block","reason":"not on main"}'` }] });
    const decision = await runPreToolUseHooks(config, { root: repo, runId: 'r', tool: 'run_command', toolInput: {} });
    expect(decision.block).toBe(true);
    expect(decision.reason).toContain('not on main');
  });
});

describe('what is still not run', () => {
  it('reports nothing: every event the file accepts runs now, PreCompact included', () => {
    const hooks = { PreToolUse: [{ command: 'a' }], PostToolUse: [{ command: 'b' }], Stop: [{ command: 'c' }], PreCompact: [{ command: 'd' }], UserPromptSubmit: [{ command: 'e' }], SessionStart: [{ command: 'f' }] };
    expect(unrunHookEvents({ hooks })).toEqual([]);
  });
});
