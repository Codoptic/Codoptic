import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hookDigest, pluginHookEntries, runPreToolUseHooks, type HookEntry, type UserHooksConfig } from '../userHooks';

// I: hooks of an approved plugin run through the same runner, with the plugin's settings in the environment. Project hooks keep their
// own pin: the plugin's entries are not part of the project's digest, and they run without a project trust.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-pluginhooks-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const call = (root: string) => ({ root, runId: 'r1', tool: 'edit_file', toolInput: {} });

describe('plugin hook entries', () => {
  it('every setting is read from the environment, so none can become shell syntax', () => {
    const entries = pluginHookEntries('docs', { PreToolUse: [{ command: 'echo ${user_config.folder} "$X" ${user_config.token}' }] }, { folder: 'notes' }, new Set(['token']), { CLAUDE_PLUGIN_OPTION_TOKEN: 'sk-SECRET' });
    const entry = entries.PreToolUse?.[0];
    expect(entry?.command).toBe('echo "$CLAUDE_PLUGIN_OPTION_FOLDER" "$X" "$CLAUDE_PLUGIN_OPTION_TOKEN"');
    expect(entry?.command).not.toContain('sk-SECRET');
    expect(entry?.env).toEqual({ CLAUDE_PLUGIN_OPTION_TOKEN: 'sk-SECRET' });
    expect(entry?.plugin).toBe('docs');
  });

  it('the project digest is the same with or without a plugin entry', async () => {
    await writeFile(path.join(dir, 'hooks.json'), '{}');
    const project: HookEntry[] = [{ command: 'true' }];
    const plugin = pluginHookEntries('docs', { PreToolUse: [{ command: 'true' }] }, {}, new Set(), {}).PreToolUse ?? [];
    const withoutPlugin = await hookDigest(dir, '{}', project);
    const withPlugin = await hookDigest(dir, '{}', [...project, ...plugin.map((entry) => ({ ...entry, plugin: 'docs' }))]);
    expect(withPlugin).toBe(withoutPlugin);
  });

  it('an approved plugin hook runs even with no project trust, and writes its file', async () => {
    const marker = path.join(dir, 'ran.txt');
    const config: UserHooksConfig = {
      hooks: { PreToolUse: [{ command: `printf ran > ${marker}`, plugin: 'docs' }] },
      pinned: { digest: '', trusted: false, count: 0 },
    };
    await runPreToolUseHooks(config, call(dir));
    expect(await readFile(marker, 'utf8')).toBe('ran');
  });

  it('a project hook still does not run without project trust', async () => {
    const marker = path.join(dir, 'project.txt');
    const config: UserHooksConfig = {
      hooks: { PreToolUse: [{ command: `printf ran > ${marker}` }] },
      pinned: { digest: '', trusted: false, count: 0 },
    };
    await runPreToolUseHooks(config, call(dir));
    await expect(readFile(marker, 'utf8')).rejects.toBeTruthy();
  });
});
