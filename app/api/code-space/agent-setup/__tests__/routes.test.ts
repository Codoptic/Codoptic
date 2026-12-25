// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as scan } from '../scan/route';
import { POST as importRoute } from '../import/route';

let root: string;
let stateDir: string;
let savedState: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-agent-setup-route-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-setup-state-'));
  savedState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await mkdir(path.join(root, '.claude/commands'), { recursive: true });
  await writeFile(path.join(root, '.claude/commands/fix.md'), '---\ndescription: Fix a bug\n---\nSECRET PROMPT TEXT');
  await writeFile(
    path.join(root, '.mcp.json'),
    JSON.stringify({ mcpServers: { github: { command: '/usr/local/bin/gh-mcp', args: ['--token', 'TOKEN_VALUE_999'] } } }),
  );
});

afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const post = (handler: (req: Request) => Promise<Response>, body: unknown) =>
  handler(new Request('http://localhost/api/code-space/agent-setup', { method: 'POST', body: JSON.stringify(body) }));

describe('POST /api/code-space/agent-setup/scan', () => {
  it('lists the items with names and never returns the prompt text or a secret value', async () => {
    const response = await post(scan, { rootPath: root });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.candidates).toContainEqual(expect.objectContaining({ kind: 'command', name: 'fix', description: 'Fix a bug' }));
    expect(body.candidates).toContainEqual(expect.objectContaining({ kind: 'mcp', name: 'github' }));
    const text = JSON.stringify(body);
    expect(text).not.toContain('SECRET PROMPT TEXT');
    expect(text).not.toContain('TOKEN_VALUE_999');
  });

  it('rejects a bad body and a path outside the allowed roots, without a file path in the error', async () => {
    expect((await post(scan, {})).status).toBe(400);
    const outside = await post(scan, { rootPath: '/etc' });
    expect(outside.status).toBe(400);
    expect(JSON.stringify(await outside.json())).not.toContain('/etc');
  });
});

describe('POST /api/code-space/agent-setup/import', () => {
  it('imports the ticked item and reports it, with no secret value in the reply', async () => {
    const candidates = (await (await post(scan, { rootPath: root })).json()).candidates as Array<{ id: string; name: string; kind: string }>;
    const id = candidates.find((c) => c.name === 'fix')?.id as string;
    const response = await post(importRoute, { rootPath: root, items: [{ id }] });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.outcomes[0]).toMatchObject({ status: 'imported', name: 'fix' });
    expect(await readFile(path.join(root, '.codoptic/commands/fix.md'), 'utf8')).toContain('SECRET PROMPT TEXT');
    // Only the ticked command was selected, so the MCP file must not be created at all.
    await expect(readFile(path.join(root, 'mcp.json'), 'utf8')).rejects.toThrow();
    expect(JSON.stringify(body)).not.toContain('TOKEN_VALUE_999');
  });

  it('rejects an id that is not the shape a scan returns, and an empty selection', async () => {
    expect((await post(importRoute, { rootPath: root, items: [{ id: '../../etc/passwd' }] })).status).toBe(400);
    expect((await post(importRoute, { rootPath: root, items: [] })).status).toBe(400);
    expect((await post(importRoute, { rootPath: root })).status).toBe(400);
  });

  it('skips an id the scan does not find, and writes nothing', async () => {
    const response = await post(importRoute, { rootPath: root, items: [{ id: 'b'.repeat(24) }] });
    const body = await response.json();
    expect(body.outcomes[0]).toMatchObject({ status: 'skipped' });
    await expect(readFile(path.join(root, '.codoptic/commands/fix.md'), 'utf8')).rejects.toThrow();
  });
});
