// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DELETE, GET, POST } from '../route';
import { requiresApprovalAuthority } from '@/lib/security/approvalAuthority';
import { rulesFile } from '@/lib/code-space/runtime/permissionRules';

// The browser does not know a server project id (the workspace keeps its own), so the rules panel names the folder.
// Same rules as /projects/[id]/permissions, same approval-secret check in the proxy.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-rules-route-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const url = (query = '') => `http://localhost/api/code-space/permission-rules${query}`;
const get = (rootPath: string) => GET(new Request(url(`?rootPath=${encodeURIComponent(rootPath)}`)));
const send = async (method: 'POST' | 'DELETE', body: unknown): Promise<Response> => (method === 'POST' ? POST : DELETE)(new Request(url(), { method, body: JSON.stringify(body) }));

describe('/api/code-space/permission-rules', () => {
  it('starts empty, adds a rule, does not repeat it, and removes it', async () => {
    expect(await (await get(root)).json()).toEqual({ rules: { allow: [], ask: [], deny: [] } });
    const added = await (await send('POST', { rootPath: root, effect: 'allow', rule: 'Bash(git status)' })).json();
    expect(added.rules.allow).toEqual(['Bash(git status)']);
    const again = await (await send('POST', { rootPath: root, effect: 'allow', rule: 'Bash(git status)' })).json();
    expect(again.rules.allow).toEqual(['Bash(git status)']);
    expect((await (await get(root)).json()).rules.allow).toEqual(['Bash(git status)']);
    const removed = await (await send('DELETE', { rootPath: root, effect: 'allow', rule: 'Bash(git status)' })).json();
    expect(removed.rules.allow).toEqual([]);
  });

  it('keeps allow, ask and deny apart, and stores them with the project state', async () => {
    await send('POST', { rootPath: root, effect: 'deny', rule: 'Bash(rm *)' });
    await send('POST', { rootPath: root, effect: 'ask', rule: 'WebFetch' });
    const rules = (await (await get(root)).json()).rules;
    expect(rules).toEqual({ allow: [], ask: ['WebFetch'], deny: ['Bash(rm *)'] });
    expect(await readFile(rulesFile(root), 'utf8').catch(() => '')).toContain('Bash(rm *)');
  });

  it('refuses an unreadable rule, a bad body and a folder outside the allowed roots', async () => {
    expect((await send('POST', { rootPath: root, effect: 'allow', rule: 'not a rule((' })).status).toBe(400);
    expect((await send('POST', { rootPath: root, effect: 'maybe', rule: 'Bash' })).status).toBe(400);
    expect((await send('POST', {})).status).toBe(400);
    expect((await get('/etc')).status).toBe(400);
    expect((await GET(new Request(url()))).status).toBe(400);
  });

  it('is an approval decision: the proxy asks for the approval secret on it', () => {
    expect(requiresApprovalAuthority('/api/code-space/permission-rules')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/permission-rules/extra')).toBe(false);
  });
});
