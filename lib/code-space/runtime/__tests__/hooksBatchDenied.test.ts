import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_EVENTS, configSourceOf, loadUserHooks, parseHooksFile, runConfigChangeHooks, runDirectoryAddedHooks, runElicitationHooks, runElicitationResultHooks, runInstructionsLoadedHooks, runInterruptHooks, runMessageDisplayHooks, runPermissionDeniedHooks, runPostCompactHooks, runPostToolBatchHooks, runPreModelSwitchHooks, runPostModelSwitchHooks, runPromptHooks, runStopFailureHooks, runTaskCompletedHooks, runTaskCreatedHooks, runTeammateIdleHooks, runWorktreeCreateHooks, runWorktreeRemoveHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-batch-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-batch-state-'));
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

describe('PermissionDenied, PostToolBatch and TaskCompleted', () => {
  it('are known events that run', () => {
    expect(HOOK_EVENTS).toEqual(expect.arrayContaining(['PermissionDenied', 'PostToolBatch', 'TaskCreated', 'TaskCompleted', 'TeammateIdle', 'PostCompact', 'WorktreeCreate', 'WorktreeRemove', 'DirectoryAdded', 'InstructionsLoaded', 'StopFailure', 'Interrupt']));
    const parsed = parseHooksFile(JSON.stringify({ hooks: { PermissionDenied: [{ command: 'true' }], PostToolBatch: [{ command: 'true' }], TaskCreated: [{ command: 'true' }], TaskCompleted: [{ command: 'true' }], TeammateIdle: [{ command: 'true' }], PostCompact: [{ command: 'true' }], WorktreeCreate: [{ command: 'true' }], WorktreeRemove: [{ command: 'true' }], DirectoryAdded: [{ command: 'true' }], InstructionsLoaded: [{ command: 'true' }], StopFailure: [{ command: 'true' }], Interrupt: [{ command: 'true' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });

  it('runs a PermissionDenied hook after a refusal and ignores its exit code', async () => {
    const marker = path.join(repo, 'denied');
    const config = await trusted({ PermissionDenied: [{ matcher: 'run_command', command: `touch ${marker}; exit 7` }] });
    await runPermissionDeniedHooks(config, { root: repo, runId: 'r', tool: 'run_command', reason: 'declined' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(marker)).resolves.toBeTruthy();
  });

  it('adds what a PostToolBatch hook printed', async () => {
    const config = await trusted({ PostToolBatch: [{ command: 'echo batch done' }] });
    expect(await runPostToolBatchHooks(config, { root: repo, runId: 'r', tools: ['read_file', 'search_text'] })).toEqual({ block: false, context: 'batch done' });
  });

  it('sends the run back when a TaskCompleted hook exits 2', async () => {
    const config = await trusted({ TaskCompleted: [{ command: 'echo still failing >&2; exit 2' }] });
    expect(await runTaskCompletedHooks(config, { root: repo, runId: 'r', summary: 'done', success: true, taskHookActive: false })).toEqual({ block: true, reason: 'still failing' });
  });

  it('runs PostCompact and WorktreeCreate hooks for their side effects', async () => {
    const compacted = path.join(repo, 'compacted');
    const made = path.join(repo, 'made');
    const config = await trusted({ PostCompact: [{ command: `touch ${compacted}` }], WorktreeCreate: [{ matcher: 'copy', command: `touch ${made}` }] });
    await runPostCompactHooks(config, { root: repo, runId: 'r', source: 'manual' });
    await runWorktreeCreateHooks(config, { root: repo, runId: 'r', id: 'copy', path: path.join(repo, 'wt') });
    const gone = path.join(repo, 'gone');
    const remove = await trusted({ WorktreeRemove: [{ matcher: 'copy', command: `touch ${gone}` }] });
    await runWorktreeRemoveHooks(remove, { root: repo, runId: 'r', id: 'copy', path: path.join(repo, 'wt') });
    const { stat } = await import('node:fs/promises');
    await expect(stat(compacted)).resolves.toBeTruthy();
    await expect(stat(made)).resolves.toBeTruthy();
    await expect(stat(gone)).resolves.toBeTruthy();
  });

  it('refuses a task list when a TaskCreated hook exits 2, and runs the other new events', async () => {
    const created = await trusted({ TaskCreated: [{ command: 'echo no secrets >&2; exit 2' }] });
    expect(await runTaskCreatedHooks(created, { root: repo, runId: 'r', texts: ['Write the login'] })).toEqual({ block: true, reason: 'no secrets' });
    const idle = path.join(repo, 'idle');
    const added = path.join(repo, 'added');
    const failed = path.join(repo, 'failed');
    const stopped = path.join(repo, 'stopped');
    const config = await trusted({
      TeammateIdle: [{ command: `touch ${idle}` }],
      DirectoryAdded: [{ command: `touch ${added}` }],
      InstructionsLoaded: [{ command: 'echo keep the rules' }],
      StopFailure: [{ command: `touch ${failed}` }],
      Interrupt: [{ command: `touch ${stopped}` }],
    });
    await runTeammateIdleHooks(config, { root: repo, runId: 'r', helper: 'h1', role: 'explorer' });
    await runDirectoryAddedHooks(config, { root: repo, runId: 'r', path: '/tmp/extra' });
    expect(await runInstructionsLoadedHooks(config, { root: repo, runId: 'r', files: ['AGENTS.md'] })).toEqual({ block: false, context: 'keep the rules' });
    await runStopFailureHooks(config, { root: repo, runId: 'r', message: 'The run failed.' });
    await runInterruptHooks(config, { root: repo, runId: 'r' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(idle)).resolves.toBeTruthy();
    await expect(stat(added)).resolves.toBeTruthy();
    await expect(stat(failed)).resolves.toBeTruthy();
    await expect(stat(stopped)).resolves.toBeTruthy();
  });

  it('runs Setup, UserPromptExpansion, model switch, MessageDisplay and elicitation hooks', async () => {
    expect(HOOK_EVENTS).toEqual(expect.arrayContaining(['Setup', 'UserPromptExpansion', 'PreModelSwitch', 'PostModelSwitch', 'MessageDisplay', 'Elicitation', 'ElicitationResult']));
    const parsed = parseHooksFile(JSON.stringify({ hooks: { Setup: [{ command: 'true' }], UserPromptExpansion: [{ command: 'true' }], PreModelSwitch: [{ command: 'true' }], PostModelSwitch: [{ command: 'true' }], MessageDisplay: [{ command: 'true' }], Elicitation: [{ command: 'true' }], ElicitationResult: [{ command: 'true' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);

    const setup = await trusted({ Setup: [{ command: 'echo setup ready' }] });
    expect(await runPromptHooks(setup, 'Setup', { root: repo, runId: 'r', prompt: 'start' })).toEqual({ block: false, context: 'setup ready' });

    const expand = await trusted({ UserPromptExpansion: [{ command: 'echo no secrets >&2; exit 2' }] });
    expect(await runPromptHooks(expand, 'UserPromptExpansion', { root: repo, runId: 'r', prompt: 'expanded', source: 'project' })).toEqual({ block: true, reason: 'no secrets' });

    const switched = await trusted({ PreModelSwitch: [{ command: 'echo stay on this model >&2; exit 2' }] });
    expect(await runPreModelSwitchHooks(switched, { root: repo, runId: 'r', from: 'old', to: 'new' })).toEqual({ block: true, reason: 'stay on this model' });

    const shown = path.join(repo, 'shown');
    const after = path.join(repo, 'after');
    const asked = path.join(repo, 'asked');
    const answered = path.join(repo, 'answered');
    const config = await trusted({
      PostModelSwitch: [{ command: `touch ${after}` }],
      MessageDisplay: [{ command: `touch ${shown}` }],
      Elicitation: [{ matcher: 'docs', command: `touch ${asked}` }],
      ElicitationResult: [{ matcher: 'docs', command: `touch ${answered}` }],
    });
    await runPostModelSwitchHooks(config, { root: repo, runId: 'r', from: 'old', to: 'new' });
    await runMessageDisplayHooks(config, { root: repo, runId: 'r', message: 'Done.' });
    expect(await runElicitationHooks(config, { root: repo, runId: 'r', server: 'docs', message: 'Which folder?' })).toEqual({ block: false });
    await runElicitationResultHooks(config, { root: repo, runId: 'r', server: 'docs', action: 'decline' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(after)).resolves.toBeTruthy();
    await expect(stat(shown)).resolves.toBeTruthy();
    await expect(stat(asked)).resolves.toBeTruthy();
    await expect(stat(answered)).resolves.toBeTruthy();

    const refuse = await trusted({ Elicitation: [{ command: 'echo not now >&2; exit 2' }] });
    expect(await runElicitationHooks(refuse, { root: repo, runId: 'r', server: 'docs', message: 'Which folder?' })).toEqual({ block: true, reason: 'not now' });
  });

  it('runs a ConfigChange hook after a settings file is written and ignores other files', async () => {
    expect(HOOK_EVENTS).toContain('ConfigChange');
    expect(configSourceOf('.agent/hooks.json')).toBe('project_settings');
    expect(configSourceOf('.claude/settings.local.json')).toBe('local_settings');
    expect(configSourceOf('src/a.ts')).toBeNull();
    const parsed = parseHooksFile(JSON.stringify({ hooks: { ConfigChange: [{ matcher: 'project_settings', command: 'true' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
    const marker = path.join(repo, 'config-changed');
    const config = await trusted({ ConfigChange: [{ matcher: 'project_settings', command: `touch ${marker}` }] });
    await runConfigChangeHooks(config, { root: repo, runId: 'r', path: 'src/a.ts' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(marker)).rejects.toBeTruthy();
    await runConfigChangeHooks(config, { root: repo, runId: 'r', path: '.agent/hooks.json' });
    await expect(stat(marker)).resolves.toBeTruthy();
  });
});
