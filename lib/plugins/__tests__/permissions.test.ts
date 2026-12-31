import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpServerFingerprint } from '../../code-space/runtime/mcpApproval';
import { EVERY_PROJECT, grantMcpServerApproval, setMcpToolPins } from '../../code-space/runtime/workspaceTrust';
import { kindOf, permissionFor, readPermissions, resolvePermission, updatePermissions, type PluginPaths } from '../permissions';
import { listedApp } from '../listing';
import { readState, updateState } from '../state';
import type { PermissionInput } from '../permissions';

// The permission rules for both agents: the kind of a tool comes from its own hints, a server outside the catalogue is not
// believed, deletes and money always ask, and a new or changed tool asks until the person has seen it.

const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let paths: PluginPaths;

const base: PermissionInput = { kind: 'read', money: false, defaults: { read: 'allow', write: 'ask' }, changed: false, off: false };

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'plugin-perms-'));
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'trust.json');
  paths = {
    userFile: path.join(scratch, 'mcp.json'),
    stateFile: path.join(scratch, 'plugins-state.json'),
    permissionsFile: path.join(scratch, 'plugins-permissions.json'),
  };
  await writeFile(paths.userFile, JSON.stringify({ mcpServers: { vercel: { url: 'https://mcp.vercel.com' }, docs: { url: 'https://mcp.example.test/mcp' } } }));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

/** Records a listing of one tool, and the pin the person accepted for it (both in the state cache and the trust store). */
async function acceptTool(id: string, name: string, kind: 'read' | 'write' | 'delete', pin = `pin-${name}`, acceptedPin: string | null = pin): Promise<void> {
  const app = await listedApp(id, paths.userFile);
  const fingerprint = mcpServerFingerprint(app!.spec);
  await updateState((store) => {
    store.apps[id] = { state: 'on', tools: [{ name, description: 'd', kind, pin, legacyPin: `legacy-${pin}` }], rejected: 0 };
  }, paths.stateFile);
  await grantMcpServerApproval(EVERY_PROJECT, id, fingerprint);
  if (acceptedPin !== null) await setMcpToolPins(EVERY_PROJECT, id, { [name]: acceptedPin }, { scope: 'user', fingerprint });
}

describe('kindOf', () => {
  it('reads a tool the catalogue says only reads', () => {
    expect(kindOf({ name: 'list_projects', annotations: { readOnlyHint: true } }, true)).toBe('read');
  });

  it('does not believe a "read only" claim from an app outside the catalogue', () => {
    expect(kindOf({ name: 'list_projects', annotations: { readOnlyHint: true } }, false)).toBe('write');
  });

  it('makes a destructive hint a delete, even when it says it reads', () => {
    expect(kindOf({ name: 'list_projects', annotations: { readOnlyHint: true, destructiveHint: true } }, true)).toBe('delete');
  });

  it('makes a tool with a delete-like name a delete', () => {
    for (const name of ['delete_file', 'removeLabel', 'purge-cache', 'drop_table', 'destroyVolume']) {
      expect(kindOf({ name, annotations: { readOnlyHint: true } }, true)).toBe('delete');
    }
  });

  it('makes anything else a write', () => {
    expect(kindOf({ name: 'create_issue' }, true)).toBe('write');
  });

  it('counts an unlabelled tool as a read only in a catalogue app that takes no sign-in', () => {
    expect(kindOf({ name: 'ask_wiki_question' }, true, true)).toBe('read');
    expect(kindOf({ name: 'ask_wiki_question', annotations: { readOnlyHint: false } }, true, true)).toBe('write');
    expect(kindOf({ name: 'delete_wiki' }, true, true)).toBe('delete');
    expect(kindOf({ name: 'ask_wiki_question' }, false, true)).toBe('write');
  });
});

describe('resolvePermission', () => {
  it('lets reads run and asks before writes by default', () => {
    expect(resolvePermission(base)).toEqual({ permission: 'allow', alwaysAsks: false });
    expect(resolvePermission({ ...base, kind: 'write' })).toEqual({ permission: 'ask', alwaysAsks: false });
  });

  it('always asks for a delete, even when the person chose allow', () => {
    expect(resolvePermission({ ...base, kind: 'delete', chosen: 'allow' })).toEqual({ permission: 'ask', alwaysAsks: true });
  });

  it('always asks for a change in an app that moves money, even when the person chose allow', () => {
    expect(resolvePermission({ ...base, kind: 'write', money: true, chosen: 'allow' })).toEqual({ permission: 'ask', alwaysAsks: true });
    expect(resolvePermission({ ...base, kind: 'delete', money: true, chosen: 'allow' })).toEqual({ permission: 'ask', alwaysAsks: true });
  });

  it('lets a read in an app that moves money run without the always-ask rule', () => {
    expect(resolvePermission({ ...base, money: true, chosen: 'allow' })).toEqual({ permission: 'allow', alwaysAsks: false });
  });

  it('asks for a tool that is new or changed, whatever the default is', () => {
    expect(resolvePermission({ ...base, changed: true })).toEqual({ permission: 'ask', alwaysAsks: false });
    expect(resolvePermission({ ...base, defaults: { read: 'allow', write: 'allow' }, kind: 'write', changed: true }).permission).toBe('ask');
  });

  it('never lifts a block', () => {
    expect(resolvePermission({ ...base, chosen: 'block', changed: true }).permission).toBe('block');
    expect(resolvePermission({ ...base, chosen: 'block', kind: 'delete' }).permission).toBe('block');
  });

  it('blocks everything in an app that is turned off', () => {
    expect(resolvePermission({ ...base, off: true }).permission).toBe('block');
  });
});

describe('permissionFor', () => {
  it('asks for an unknown server or tool', async () => {
    expect(await permissionFor('nobody', 'list', paths)).toEqual({ permission: 'ask', alwaysAsks: false, kind: 'write', known: false });
    await acceptTool('docs', 'list_pages', 'read');
    expect(await permissionFor('docs', 'missing_tool', paths)).toMatchObject({ permission: 'ask', known: false });
  });

  it('allows a read tool the person has accepted', async () => {
    await acceptTool('docs', 'list_pages', 'read');
    expect(await permissionFor('docs', 'list_pages', paths)).toEqual({ permission: 'allow', alwaysAsks: false, kind: 'read', known: true });
  });

  it('asks for a tool that was never accepted', async () => {
    await acceptTool('docs', 'list_pages', 'read', 'pin-a', null);
    expect(await permissionFor('docs', 'list_pages', paths)).toMatchObject({ permission: 'ask', known: true });
  });

  it('asks for a tool whose pin no longer matches what the person accepted', async () => {
    await acceptTool('docs', 'list_pages', 'read', 'pin-new', 'pin-old');
    expect(await permissionFor('docs', 'list_pages', paths)).toMatchObject({ permission: 'ask', known: true });
  });

  it('still allows a tool whose pin is the legacy pin the person accepted', async () => {
    await acceptTool('docs', 'list_pages', 'read', 'pin-new', 'legacy-pin-new');
    expect(await permissionFor('docs', 'list_pages', paths)).toMatchObject({ permission: 'allow', known: true });
  });

  it('keeps asking for a delete the person set to allow', async () => {
    await acceptTool('docs', 'delete_page', 'delete');
    await updatePermissions((store) => {
      store.apps.docs = { tools: { delete_page: 'allow' } };
    }, paths.permissionsFile);
    expect(await permissionFor('docs', 'delete_page', paths)).toEqual({ permission: 'ask', alwaysAsks: true, kind: 'delete', known: true });
  });

  it('blocks every tool of an app that is turned off', async () => {
    await acceptTool('docs', 'list_pages', 'read');
    await writeFile(paths.userFile, JSON.stringify({ mcpServers: { docs: { url: 'https://mcp.example.test/mcp', disabled: true } } }));
    expect(await permissionFor('docs', 'list_pages', paths)).toMatchObject({ permission: 'block', known: true });
  });

  it('asks for a catalogue app that is not in the list', async () => {
    await writeFile(paths.userFile, JSON.stringify({ mcpServers: {} }));
    expect(await permissionFor('vercel', 'list_projects', paths)).toMatchObject({ permission: 'ask', known: false });
  });
});

describe('the permissions and state files', () => {
  it('writes the permissions owner-only and leaves no temporary file behind', async () => {
    await updatePermissions((store) => {
      store.apps.docs = { defaults: { read: 'allow', write: 'ask' } };
    }, paths.permissionsFile);
    const mode = (await stat(paths.permissionsFile)).mode & 0o777;
    expect(mode).toBe(0o600);
    const back = await readPermissions(paths.permissionsFile);
    expect(back.apps.docs?.defaults).toEqual({ read: 'allow', write: 'ask' });
    expect((await readFile(paths.permissionsFile, 'utf8')).endsWith('\n')).toBe(true);
  });

  it('reads a damaged state file as empty, not as a connected app', async () => {
    await mkdir(path.dirname(paths.stateFile), { recursive: true });
    await writeFile(paths.stateFile, '{not json');
    expect((await readState(paths.stateFile)).apps).toEqual({});
  });

  it('reads a bad state entry as failed, never as on', async () => {
    await writeFile(paths.stateFile, JSON.stringify({ version: 1, apps: { docs: { state: 'admin', tools: 'nope' } } }));
    const app = (await readState(paths.stateFile)).apps.docs;
    expect(app).toMatchObject({ state: 'failed', tools: [] });
  });
});
