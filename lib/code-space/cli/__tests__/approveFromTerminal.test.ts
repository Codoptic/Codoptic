import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunClient, APPROVE_OFF_MESSAGE, RunCommandError } from '../runClient';
import { EXIT } from '../exec';
import { enableTerminalApproval, disableTerminalApproval, readTerminalApprovalSecret, terminalApprovalFile, TERMINAL_APPROVAL_HEADER } from '../../../security/terminalApproval';

const BASE = 'http://127.0.0.1:3404';
let dir: string;
let saved: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-cli-approve-'));
  saved = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(() => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

/** A fake server that refuses an approval without the terminal header, and records what it was sent. */
function fakeServer(seen: Array<{ url: string; headers: Record<string, string>; method?: string }>) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = { ...(init?.headers as Record<string, string>) };
    seen.push({ url, headers, method: init?.method });
    const wanted = headers[TERMINAL_APPROVAL_HEADER];
    const refused = url.endsWith('/approve') && (!wanted || wanted !== readTerminalApprovalSecret(terminalApprovalFile()));
    return refused ? Response.json({ error: 'refused' }, { status: 403 }) : Response.json({ ok: true }, { status: 200 });
  }) as typeof fetch;
}

const client = (fetchImpl: typeof fetch) => new RunClient({ baseUrl: BASE, fetch: fetchImpl, headers: () => ({ Authorization: 'Bearer test' }) });

describe('codoptic approve and decline from the terminal (V4 point 1)', () => {
  it('with the switch off, approving says so, names the page, exits 3 and does not mention the token', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const error = await client(fakeServer(seen)).decide('call-1', { approve: true, scope: 'once' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RunCommandError);
    expect((error as RunCommandError).exitCode).toBe(EXIT.approval);
    const message = (error as Error).message;
    expect(message).toBe(APPROVE_OFF_MESSAGE(BASE));
    expect(message).toContain("Turn on 'Approve from the terminal and editors' in Settings, once");
    expect(message).toContain(`${BASE}/settings`);
    expect(message).not.toContain('CODOPTIC_API_TOKEN');
    expect(seen[0]!.headers[TERMINAL_APPROVAL_HEADER]).toBeUndefined();
  });

  it('with the switch on, approving sends the secret in its own header and succeeds', async () => {
    enableTerminalApproval(terminalApprovalFile());
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    await client(fakeServer(seen)).decide('call-1', { approve: true, scope: 'session' });
    expect(seen[0]!.headers[TERMINAL_APPROVAL_HEADER]).toBe(readTerminalApprovalSecret(terminalApprovalFile()));
    expect(seen[0]!.headers.Authorization).toBe('Bearer test');
    disableTerminalApproval(terminalApprovalFile());
  });

  it('declining sends the token only, never the secret', async () => {
    enableTerminalApproval(terminalApprovalFile());
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    await client(fakeServer(seen)).decide('call-1', { approve: false, reason: 'no' });
    expect(seen[0]!.url).toMatch(/\/reject$/);
    expect(seen[0]!.headers[TERMINAL_APPROVAL_HEADER]).toBeUndefined();
    disableTerminalApproval(terminalApprovalFile());
  });
});
