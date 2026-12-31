import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addUserServer, removeUserServer, setUserServerDisabled } from '../userServers';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'user-servers-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('two changes to the app list at the same time', () => {
  it('keeps both apps, and every later change, and leaves no other file behind', async () => {
    const file = path.join(dir, '.codoptic', 'mcp.json');
    const names = ['deepwiki', 'context7', 'notion', 'linear', 'figma'];
    await Promise.all(names.map((name) => addUserServer(file, { name, url: `https://${name}.example/mcp` })));
    expect(Object.keys(JSON.parse(await readFile(file, 'utf8')).mcpServers).sort()).toEqual([...names].sort());
    await Promise.all([setUserServerDisabled(file, 'notion', true), removeUserServer(file, 'figma'), addUserServer(file, { name: 'stripe', url: 'https://stripe.example/mcp' })]);
    const { mcpServers } = JSON.parse(await readFile(file, 'utf8'));
    expect(Object.keys(mcpServers).sort()).toEqual(['context7', 'deepwiki', 'linear', 'notion', 'stripe']);
    expect(mcpServers.notion.disabled).toBe(true);
    expect(await readdir(path.dirname(file))).toEqual(['mcp.json']);
  });
});
