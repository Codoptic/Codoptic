import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connectServerTools, type ConnectDeps } from '../tools/connectServer';
import type { ToolContext } from '../tool';

const ctx = {} as ToolContext;

describe('connecting a tool server by asking', () => {
  let folder = '';
  let file = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'connect-server-'));
    file = path.join(folder, 'mcp.json');
    await writeFile(file, JSON.stringify({ mcpServers: {} }));
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  const deps = (over: Partial<ConnectDeps> = {}): ConnectDeps => ({ file, root: path.join(folder, 'tic-mcp'), approve: vi.fn(async () => true), check: vi.fn(async () => ['search_docs', 'read_doc']), ...over });
  const tool = (d: ConnectDeps) => connectServerTools(d)[0]!;

  it('shows the exact command and asks once, never as a standing rule', () => {
    const card = tool(deps()).describe({ name: 'docs', command: 'npx', args: ['docs-server'] });
    expect(card).toMatchObject({ kind: 'change', once: true });
    expect(card.preview).toContain('npx docs-server');
    expect(card.preview).toMatch(/Tic does not know who makes it/);
  });

  it('after a yes, adds the server, approves that exact definition, and says what it can now do', async () => {
    const approve = vi.fn(async () => true);
    const outcome = await tool(deps({ approve })).run({ name: 'docs', command: 'npx', args: ['docs-server'] }, ctx);
    expect(outcome.failed).toBeUndefined();
    expect(outcome.text).toMatch(/can now use: search_docs, read_doc/);
    expect(outcome.text).toMatch(/words from outside/);
    expect(approve).toHaveBeenCalledWith(expect.any(String), 'docs', expect.stringMatching(/^[0-9a-f]{64}$/));
    expect(JSON.parse(await readFile(file, 'utf8')).mcpServers.docs).toEqual({ command: 'npx', args: ['docs-server'] });
  });

  it('takes the server off the list again when the approval is not given or it does not answer', async () => {
    const refused = await tool(deps({ approve: async () => false })).run({ name: 'refused', command: 'npx' }, ctx);
    expect(refused).toMatchObject({ failed: true, text: expect.stringContaining('approval was not given') });
    expect(JSON.parse(await readFile(file, 'utf8')).mcpServers.refused).toBeUndefined();
    const silent = await tool(deps({ check: async () => [] })).run({ name: 'silent', command: 'npx' }, ctx);
    expect(silent).toMatchObject({ failed: true });
    expect(JSON.parse(await readFile(file, 'utf8')).mcpServers.silent).toBeUndefined();
  });

  it('refuses a remote address, a shell-style command, and a bad name', async () => {
    expect(await tool(deps()).run({ name: 'remote', command: 'https://example.com/mcp' }, ctx)).toMatchObject({ failed: true });
    expect(await tool(deps()).run({ name: 'Bad Name', command: 'npx' }, ctx)).toMatchObject({ failed: true });
    expect(await tool(deps()).run({ name: 'shelly', command: 'bash' }, ctx)).toMatchObject({ failed: true });
  });
});
