import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LineRpc, listenPrivately } from '@/lib/browser-bridge/rpc';

// Builds the Swift app with the installed compiler into a temporary folder, then runs it directly (never through the
// owner's Applications folder, never as a login item). Skipped where there is no Mac or no compiler.
const run = promisify(execFile);
const ROOT = path.join(os.tmpdir(), `askkey-helper-${process.pid}`);
const BIN = path.join(ROOT, 'askkey');
const SOCK = path.join(ROOT, 's');
const SOURCE = path.join(process.cwd(), 'extensions', 'ask-key', 'main.swift');

describe.runIf(process.platform === 'darwin')('the Swift ask box app', () => {
  let child: ChildProcess | null = null;
  let rpc: LineRpc | null = null;
  let server: import('node:net').Server | null = null;
  let helperGone = false;

  beforeAll(async () => {
    mkdirSync(ROOT, { recursive: true });
    await run('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx14.0`, SOURCE, '-o', BIN], { timeout: 180_000 });
  }, 200_000);

  afterAll(async () => {
    if (rpc && !helperGone) await rpc.send('quit', {}).catch(() => undefined);
    child?.kill('SIGTERM');
    server?.close();
    rmSync(ROOT, { recursive: true, force: true });
  });

  it('passes its own address rule on sample addresses', async () => {
    const { stdout } = await run(BIN, ['--selftest']);
    expect(stdout).toMatch(/selftest ok 10/);
  });

  it('registers its shortcut and answers status and quit over its socket', async () => {
    const hello = new Promise<void>((resolve) => {
      listenPrivately(SOCK, (socket) => {
        rpc = new LineRpc(socket, 'test', (message) => {
          if (message.event === 'hello') resolve();
        }, () => { helperGone = true; });
      }).then((found) => { server = found; });
    });
    // Control, Option, Shift and F12: a key nobody uses, so a real Codoptic Ask on this Mac is not disturbed.
    child = spawn(BIN, ['--socket', SOCK, '--url', 'http://127.0.0.1:3299/ask', '--key', '111', '--mods', '6656'], { stdio: 'ignore' });
    await hello;
    const status = await rpc!.send<{ visible: boolean; registered: boolean; allowed: boolean; url: string }>('status', {});
    expect(status).toMatchObject({ visible: false, allowed: true, url: 'http://127.0.0.1:3299/ask' });
    // Control, Option and Shift together: 4096 + 2048 + 512.
    expect(status.registered).toBe(true);
    await rpc!.send('quit', {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(helperGone).toBe(true);
  }, 60_000);
});
