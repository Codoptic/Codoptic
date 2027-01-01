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

describe('a session is remembered when the server accepts its run', () => {
  it('a run whose connection breaks after the server accepted it still leaves its session for --continue', async () => {
    const options = parseExecArgs(['--cwd', dir, 'start the migration'], {}, dir);
    if (!options.ok) throw new Error('parse failed');
    const sessionId = options.options.sessionId;
    // The server answers 200 and starts the stream, then the connection drops before any event.
    const broken = depsWith(async () => {
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'structured_event', event: { type: 'run.started', runId: 'run:1', payload: {} } })}\n\n`));
          controller.error(new TypeError('terminated'));
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }, {
      onStart: async ({ sessionId: started }) => rememberSession(file, dir, started, 1000, 'start the migration'),
    });
    const code = await runExec(options.options, broken);
    expect(code).not.toBe(0);
    expect(await lastSessionFor(file, dir)).toBe(sessionId);
  });

  it('a run the server never accepted (unreachable, or refused) is not remembered', async () => {
    const options = parseExecArgs(['--cwd', dir, '--session', 'cli-never-1', 'keep going'], {}, dir);
    if (!options.ok) throw new Error('parse failed');
    const calls: string[] = [];
    const deps = depsWith(async () => {
      calls.push('request');
      return new Response('nope', { status: 500 });
    }, {
      onStart: async ({ sessionId }) => {
        calls.push(`start ${sessionId}`);
        await rememberSession(file, dir, sessionId, 1000, 'keep going');
      },
    });
    await runExec(options.options, deps);
    expect(calls).toEqual(['request']);
    expect(await lastSessionFor(file, dir)).toBeNull();
    await expect(runExec(options.options, depsWith(async () => { throw new TypeError('fetch failed'); }, { onStart: async () => undefined }))).resolves.not.toBe(0);
  });
});
