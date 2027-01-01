// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseExecArgs, runExec, type ExecDeps } from '../exec';
import { lastSessionFor, rememberSession } from '../lastSession';

// A session is remembered when its run starts. If the connection breaks ("terminated", the server restarted), the server may
// already hold the conversation, so --continue must still find it and pick up what the run did meanwhile.

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'session-start-'));
  file = path.join(dir, 'cli-sessions.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function depsWith(fetchImpl: typeof fetch, overrides: Partial<ExecDeps> = {}): ExecDeps {
  return {
    fetch: fetchImpl,
    now: () => 1000,
    stdout: () => undefined,
    stderr: () => undefined,
    headers: () => ({}),
    creds: { providerId: 'freerouter', apiKey: '', model: 'test-model' },
    ...overrides,
  };
}

describe('a session is remembered when it starts', () => {
  it('a run whose connection breaks before any answer still leaves its session for --continue', async () => {
    const options = parseExecArgs(['--cwd', dir, 'start the migration'], {}, dir);
    if (!options.ok) throw new Error('parse failed');
    const sessionId = options.options.sessionId;
    const broken = depsWith(async () => {
      throw new TypeError('terminated');
    }, {
      onStart: async ({ sessionId: started }) => rememberSession(file, dir, started, 1000, 'start the migration'),
    });
    const code = await runExec(options.options, broken);
    expect(code).not.toBe(0);
    expect(await lastSessionFor(file, dir)).toBe(sessionId);
  });

  it('the run is remembered with the id it was given, before the server is asked', async () => {
    const options = parseExecArgs(['--cwd', dir, '--session', 'cli-known-1', 'keep going'], {}, dir);
    if (!options.ok) throw new Error('parse failed');
    const order: string[] = [];
    await runExec(options.options, depsWith(async (url) => {
      order.push(`request ${url}`);
      return new Response('nope', { status: 500 });
    }, {
      onStart: async ({ sessionId }) => {
        order.push(`start ${sessionId}`);
        await rememberSession(file, dir, sessionId, 1000, 'keep going');
      },
    }));
    expect(order[0]).toBe('start cli-known-1');
    expect(order[1]).toMatch(/^request /);
    expect(await lastSessionFor(file, dir)).toBe('cli-known-1');
  });
});
