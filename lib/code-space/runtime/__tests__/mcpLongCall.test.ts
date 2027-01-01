import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { McpSession } from '../mcp/session';
import type { StdioServerSpec } from '../mcp/configFile';

// Round six W6.1 (audit A3 F1, disproof D3 F1). A call past the server's limit used to fail at the limit and kill the server, and
// progress did not extend it. Now progress restarts the window, the whole call stops at a ceiling, and a limit that fires is a cancel.
// The fixture answers `echo` after FIXTURE_DELAY_MS. Limits are scaled down (1 s window, 3 s answer) so the test waits for the
// events themselves, not for a fixed time; the same logic covers the 30 s window and the 40 s answer of the real case.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');

function stdio(env: Record<string, string>, timeoutMs: number): StdioServerSpec {
  return { name: 'fx', scope: 'project', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { FIXTURE_MODE: 'slow-answer', ...env }, timeoutMs };
}

describe('a long tool call', () => {
  it('a call that answers after the window succeeds when it reports progress', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '3000', FIXTURE_PROGRESS_MS: '300' }, 1000));
    await session.start();
    const progress: number[] = [];
    const outcome = await session.callTool('echo', { text: 'x' }, { onProgress: (report) => progress.push(report.progress) });
    expect(outcome.text).toBe('answered after 3000 ms');
    expect(progress.length).toBeGreaterThan(3);
    await session.close();
  });

  it('a call that never reports progress fails at the window and its server is killed, as a silent hang (not a crash in the run)', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '3000' }, 1000));
    await session.start();
    const pid = session.pid;
    const started = Date.now();
    await expect(session.callTool('echo', { text: 'x' })).rejects.toMatchObject({ code: 'mcp_call_timeout' });
    expect(Date.now() - started).toBeLessThan(2500);
    expect(session.killedByTimeout).toBe(true);
    expect(session.state).not.toBe('ready');
    expect(pid).toBeDefined();
    await session.close();
  });

  it('a call that reported progress and then went silent fails at the window, and the server keeps running', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '30000', FIXTURE_PROGRESS_MS: '200', FIXTURE_PROGRESS_COUNT: '2' }, 1000));
    await session.start();
    await expect(session.callTool('echo', { text: 'x' }, { onProgress: () => undefined })).rejects.toMatchObject({ code: 'mcp_call_timeout' });
    expect(session.state).toBe('ready');
    expect(session.killedByTimeout).toBe(false);
    await expect(session.callTool('ping', {})).resolves.toMatchObject({ text: 'pong' });
    await session.close();
  });

  it('progress cannot carry a call past the whole-call ceiling', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '30000', FIXTURE_PROGRESS_MS: '200' }, 1000), { maxCallMs: 1500 });
    await session.start();
    const started = Date.now();
    await expect(session.callTool('echo', { text: 'x' }, { onProgress: () => undefined })).rejects.toMatchObject({ code: 'mcp_call_timeout' });
    expect(Date.now() - started).toBeLessThan(6000);
    expect(session.state).toBe('ready');
    await session.close();
  });

  it('a stop still ends a call that reports progress, with the cancelled code', async () => {
    const session = new McpSession(stdio({ FIXTURE_DELAY_MS: '30000', FIXTURE_PROGRESS_MS: '200' }, 1000));
    await session.start();
    const controller = new AbortController();
    const pending = session.callTool('echo', { text: 'x' }, { signal: controller.signal, onProgress: () => undefined });
    setTimeout(() => controller.abort(), 500);
    await expect(pending).rejects.toMatchObject({ code: 'mcp_call_cancelled' });
    expect(session.state).toBe('ready');
    await session.close();
  });
});
