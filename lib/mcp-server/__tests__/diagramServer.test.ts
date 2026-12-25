import { mkdtemp, readFile, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiagramServer } from '../diagramServer';

let root: string;
let outside: string;
let client: Client;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'mcp-diagram-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'mcp-outside-'));
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src/api.ts'), 'export function api() {}\n');
  await writeFile(path.join(root, '.env'), 'KEY=hunter2\n');
  await writeFile(path.join(outside, 'x.dsl'), 'A > B\n');
  await symlink(outside, path.join(root, 'out'));
  await symlink(path.join(root, '.env'), path.join(root, 'notes.txt'));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createDiagramServer(root).connect(a);
  client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
});

afterEach(async () => {
  await client.close();
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  return { error: result.isError === true, text: (result.content as Array<{ text: string }>)[0]!.text };
}
const revisionIn = (text: string) => /"revision":"(\w+)"/.exec(text)![1];

const DSL = 'API [source: "src/api.ts:1"]\nStore\nAPI > Store: reads\n';

describe('diagram MCP server', () => {
  it('offers the diagram and run tools, five of them read-only, and the language in its instructions', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'check_diagram',
      'read_diagram',
      'write_diagram',
      'check_diagram_drift',
      'start_run',
      'get_run',
      'wait_run',
      'send_instruction',
      'stop_run',
    ]);
    expect(tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name)).toEqual(['check_diagram', 'read_diagram', 'check_diagram_drift', 'get_run', 'wait_run']);
    expect(client.getInstructions()).toContain('Name [icon: server');
  });

  it('saves, reads back and replaces only with the revision read', async () => {
    expect((await call('write_diagram', { path: 'docs/a.codoptic', dsl: DSL })).error).toBe(false);
    const read = await call('read_diagram', { path: 'docs/a.codoptic' });
    expect(read.text).toContain('API > Store: reads');
    const next = `${DSL}Cache\nAPI > Cache: reads\n`;
    expect((await call('write_diagram', { path: 'docs/a.codoptic', dsl: next })).text).toContain('exists');
    expect((await call('write_diagram', { path: 'docs/a.codoptic', dsl: next, revision: '0000' })).text).toContain('changed since');
    expect((await call('write_diagram', { path: 'docs/a.codoptic', dsl: next, revision: revisionIn(read.text) })).error).toBe(false);
    expect(await readFile(path.join(root, 'docs/a.codoptic'), 'utf8')).toBe(next);
    expect((await call('check_diagram_drift', { path: 'docs/a.codoptic' })).text).toContain('"checked":1');
  });

  it('writes nothing that would be drawn wrongly, and names a source that is not there', async () => {
    const bad = await call('write_diagram', { path: 'b.dsl', dsl: 'A [source: "src/nope.ts"]\nA > Missing\n' });
    expect(bad.error).toBe(true);
    expect(bad.text).toContain('Nothing was written');
    expect(bad.text).toContain('src/nope.ts');
    await expect(readFile(path.join(root, 'b.dsl'), 'utf8')).rejects.toThrow();
  });

  it('stays inside the project and away from secrets and other files', async () => {
    for (const file of ['../x.dsl', path.join(outside, 'x.dsl'), 'out/x.dsl']) {
      expect((await call('read_diagram', { path: file })).error, file).toBe(true);
      expect((await call('write_diagram', { path: file, dsl: DSL })).error, file).toBe(true);
    }
    for (const file of ['notes.txt', '.env']) {
      const answer = await call('read_diagram', { path: file });
      expect(answer.error, file).toBe(true);
      expect(answer.text).not.toContain('hunter2');
    }
    expect((await call('write_diagram', { path: 'src/api.ts', dsl: DSL })).text).toContain('not a diagram file');
    await writeFile(path.join(root, 'readme.txt'), 'Install it, then run it [see below {\n');
    const read = await call('read_diagram', { path: 'readme.txt' });
    expect((await call('write_diagram', { path: 'readme.txt', dsl: DSL, revision: revisionIn(read.text) })).text).toContain('does not hold a sound diagram');
  });
});
