// @vitest-environment node
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LspClient, MAX_OPEN_DOCUMENTS } from '../client';
import { stopGroupsWithGrace } from '../manager';

// QA pass 2 LSP-4 and LSP-5: a server that ignores SIGTERM outlived Codoptic, and every file ever edited stayed open in the server.

const FAKE = path.join(__dirname, '..', '__fixtures__', 'fakeServer.mjs');
const ROOT = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__');
const clients: LspClient[] = [];
let temp = '';

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  if (temp) await rm(temp, { recursive: true, force: true });
  temp = '';
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (check: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
};

describe('LSP-5: a document is closed in the server once too many are open', () => {
  it('sends didClose for the oldest documents past the cap, and none below it', async () => {
    temp = await mkdtemp(path.join(os.tmpdir(), 'lsp-life-'));
    const log = path.join(temp, 'methods.log');
    await writeFile(log, '');
    const client = await LspClient.start({ command: process.execPath, args: [FAKE], cwd: ROOT, env: { FAKE_METHOD_LOG: log }, initTimeoutMs: 5000 });
    clients.push(client);
    const total = MAX_OPEN_DOCUMENTS + 6;
    for (let index = 0; index < total; index += 1) {
      await client.syncAndDiagnose(path.join(ROOT, `doc-${index}.txt`), 'fine\n', 'plaintext', { waitMs: 30 });
    }
    await until(() => true, 100);
    const methods = (await readFile(log, 'utf8')).split('\n').filter(Boolean);
    expect(methods.filter((method) => method === 'textDocument/didOpen')).toHaveLength(total);
    expect(methods.filter((method) => method === 'textDocument/didClose')).toHaveLength(6);
  }, 60_000);

  it('a file that was closed and is edited again is opened again, not changed', async () => {
    temp = await mkdtemp(path.join(os.tmpdir(), 'lsp-life-'));
    const log = path.join(temp, 'methods.log');
    await writeFile(log, '');
    const client = await LspClient.start({ command: process.execPath, args: [FAKE], cwd: ROOT, env: { FAKE_METHOD_LOG: log }, initTimeoutMs: 5000 });
    clients.push(client);
    for (let index = 0; index < MAX_OPEN_DOCUMENTS + 1; index += 1) {
      await client.syncAndDiagnose(path.join(ROOT, `doc-${index}.txt`), 'fine\n', 'plaintext', { waitMs: 30 });
    }
    // doc-0 was the oldest and is closed now.
    const again = await client.syncAndDiagnose(path.join(ROOT, 'doc-0.txt'), 'BAD here\n', 'plaintext', { waitMs: 2000 });
    expect(again.items.length).toBeGreaterThan(0);
    const methods = (await readFile(log, 'utf8')).split('\n').filter(Boolean);
    expect(methods.filter((method) => method === 'textDocument/didChange')).toHaveLength(0);
  }, 60_000);
});

describe('LSP-4: a server that ignores SIGTERM is killed after a grace period when Codoptic exits', () => {
  it('stops the group with SIGKILL even though the server ignores SIGTERM', async () => {
    const child = spawn(process.execPath, [FAKE], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, FAKE_MODE: 'stubborn' } });
    const pid = child.pid!;
    expect(await until(() => alive(pid), 2000)).toBe(true);
    // Give the fake time to install its SIGTERM handler.
    await new Promise((resolve) => setTimeout(resolve, 400));
    stopGroupsWithGrace([pid], 300);
    // The term alone does not stop it.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(alive(pid)).toBe(true);
    // The later kill does.
    expect(await until(() => !alive(pid), 4000)).toBe(true);
  }, 20_000);
});
