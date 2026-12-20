import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_EVENTS, loadUserHooks, runStopHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

// Parity build, hooks (Claude Code SubagentStop): when a helper says it is done, a trusted SubagentStop command can send it back
// to work, with the same exit-code and JSON rules as Stop. A Stop hook does not run for a helper, and SubagentStop does not run
// for the main run.

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks4-repo-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks4-state-'));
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

const done = { runId: 'r', summary: 'Reviewed the module', success: true, stopHookActive: false };

describe('SubagentStop', () => {
  it('is a known event that runs', () => {
    expect(HOOK_EVENTS).toContain('SubagentStop');
    expect(unrunHookEvents({ hooks: { SubagentStop: [{ command: 'true' }] } })).toEqual([]);
  });

  it('sends a helper back to work on exit 2 or a block decision, and lets it finish on a quiet exit', async () => {
    const exit2 = await trusted({ SubagentStop: [{ command: 'echo "add the missing test" >&2; exit 2' }] });
    expect(await runStopHooks(exit2, { ...done, root: repo }, {}, 'SubagentStop')).toEqual({ block: true, reason: 'add the missing test' });
    const json = await trusted({ SubagentStop: [{ command: `echo '{"decision":"block","reason":"cite the files"}'` }] });
    expect(await runStopHooks(json, { ...done, root: repo }, {}, 'SubagentStop')).toEqual({ block: true, reason: 'cite the files' });
    const quiet = await trusted({ SubagentStop: [{ command: 'true' }] });
    expect(await runStopHooks(quiet, { ...done, root: repo }, {}, 'SubagentStop')).toEqual({ block: false });
  });

  it('runs only its own event: a Stop hook is not run for a helper and a SubagentStop hook is not run for the main run', async () => {
    const config = await trusted({ Stop: [{ command: 'echo "main only" >&2; exit 2' }], SubagentStop: [{ command: 'echo "helper only" >&2; exit 2' }] });
    expect(await runStopHooks(config, { ...done, root: repo }, {}, 'SubagentStop')).toMatchObject({ reason: 'helper only' });
    expect(await runStopHooks(config, { ...done, root: repo })).toMatchObject({ reason: 'main only' });
  });

  it('names itself in a notice and gives the hook the event name', async () => {
    const failing = await trusted({ SubagentStop: [{ command: 'exit 7' }] });
    expect((await runStopHooks(failing, { ...done, root: repo }, {}, 'SubagentStop')).notice).toMatch(/SubagentStop hook exited with code 7/);
    const echo = await trusted({ SubagentStop: [{ command: `node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{console.error(JSON.parse(d).event);process.exit(2)})"` }] });
    expect((await runStopHooks(echo, { ...done, root: repo }, {}, 'SubagentStop')).reason).toBe('SubagentStop');
  });
});
