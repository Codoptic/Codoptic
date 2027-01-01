import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { McpSession } from '../../code-space/runtime/mcp/session';
import { parseMcpConfig, type BuiltinServerSpec } from '../../code-space/runtime/mcp/configFile';
import { setBuiltinFactory } from '../../code-space/runtime/mcp/builtins';
import { startRunMcp } from '../../code-space/runtime/mcp/runtime';
import { createGoogleServer, hintsFor } from '../server';
import { googleCodeSpec, GOOGLE_BUILTIN_NAME } from '../codeSpec';
import { googleTools } from '../../tic/connectors/google';
import { TODAYS_STORED_FORM, fakeSecrets, standIn } from './standIn';

/** The Code spec for the given switches, for the tests. */
const codeSpec = (apps: Record<string, boolean>) => googleCodeSpec({ on: true, code: true, apps: apps as never }) as BuiltinServerSpec;

function useStandIn(apps: readonly string[]) {
  const net = standIn();
  const deps = { fetch: net.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000, now: () => net.seen.at(-1)?.at ?? 0 };
  setBuiltinFactory((spec) => createGoogleServer(deps, spec.apps as never));
  return { net, apps };
}

afterEach(() => setBuiltinFactory(undefined));

describe('only Codoptic adds Google to the coding agent', () => {
  it('a project or person file cannot name a built-in server', () => {
    const named = parseMcpConfig(JSON.stringify({ mcpServers: { google: { transport: 'builtin', builtin: 'google' } } }), 'project');
    const implicit = parseMcpConfig(JSON.stringify({ mcpServers: { google: { builtin: 'google', command: 'node', args: [] } } }), 'project');
    for (const result of [named, implicit]) {
      const builtins = result.ok ? result.servers.filter((s) => (s as { transport: string }).transport === 'builtin') : [];
      expect(builtins).toEqual([]);
    }
    expect(named.ok).toBe(false);
  });

  it('a person’s own server named google is kept, with Code’s Google on or off (A10); only codoptic-google is reserved', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'google-code-'));
    writeFileSync(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { google: { command: 'definitely-not-run', args: [] } } }));
    const withCode = await startRunMcp(root, false, path.join(root, 'none.json'), { builtins: [codeSpec({ gmail: true })] });
    expect(withCode.findings.some((f) => f.includes('belongs to Codoptic'))).toBe(false);
    expect(withCode.servers.map((s) => s.name)).toContain('google');
    expect(withCode.servers.map((s) => s.name)).toContain(GOOGLE_BUILTIN_NAME);
    await withCode.manager.close();
    const codeOff = await startRunMcp(root, false, path.join(root, 'none.json'), { builtins: [] });
    expect(codeOff.findings.some((f) => f.includes('belongs to Codoptic'))).toBe(false);
    expect(codeOff.servers.map((s) => s.name)).toContain('google');
    await codeOff.manager.close();
  });

  it('a file server that names itself as a built-in is still not used (the rule for files is unchanged)', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'google-code-'));
    writeFileSync(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { [GOOGLE_BUILTIN_NAME]: { command: 'definitely-not-run', args: [] } } }));
    const run = await startRunMcp(root, false, path.join(root, 'none.json'), { builtins: [codeSpec({ gmail: true })] });
    expect(run.findings.some((f) => f.includes('belongs to Codoptic'))).toBe(true);
    expect(run.servers.filter((s) => s.name === GOOGLE_BUILTIN_NAME).map((s) => s.transport)).toEqual(['builtin']);
    await run.manager.close();
  });

  it('Code starts off: no switch, no built-in server; a switch with no app on is no server either', () => {
    expect(googleCodeSpec(undefined)).toBeUndefined();
    expect(googleCodeSpec({ on: true })).toBeUndefined();
    expect(googleCodeSpec({ on: false, code: true })).toBeUndefined();
    expect(googleCodeSpec({ on: true, code: true, apps: { gmail: false, calendar: false, drive: false } as never })).toBeUndefined();
    expect(googleCodeSpec({ on: true, code: true })?.apps).toEqual(['gmail', 'calendar', 'drive']);
  });

  it('the built-in server starts with no process and no token in its spec', () => {
    const spec = codeSpec({ gmail: true });
    expect(JSON.stringify(spec)).not.toMatch(/secret|refresh|token|command|args|env/i);
    expect(GOOGLE_BUILTIN_NAME).toBe('codoptic-google');
  });
});

describe('the built-in server is joined in memory and lists only the switched-on apps', () => {
  it('lists the tools of the switched-on apps, with honest hints, and calls one', async () => {
    const { net } = useStandIn(['gmail', 'calendar']);
    const session = new McpSession(codeSpec({ gmail: true, calendar: true, drive: false }));
    await session.start();
    const listed = await session.listTools();
    const names = listed.tools.map((t) => t.name);
    expect(names).toContain('gmail_search');
    expect(names).toContain('gcal_events');
    expect(names.some((n) => n.startsWith('drive_') || n.startsWith('docs_'))).toBe(false);
    const search = listed.tools.find((t) => t.name === 'gmail_search')!;
    expect(search.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    const send = listed.tools.find((t) => t.name === 'gmail_send')!;
    expect(send.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    const out = await session.callTool('gmail_search', { query: 'invoice' });
    expect(out.text).toContain('Ann <ann@example.com>');
    expect(net.seen.length).toBeGreaterThan(0);
    await session.close();
  });

  it('a send reaches Google once and a failed Google reply is marked as an error', async () => {
    const { net } = useStandIn(['gmail']);
    net.faults.push({ match: (u) => u.endsWith('/messages/send'), kind: 'status', status: 403 });
    const session = new McpSession(codeSpec({ gmail: true }));
    await session.start();
    const out = await session.callTool('gmail_send', { to: ['ann@example.com'], subject: 'Hi', body: 'x' });
    expect(out.isError).toBe(true);
    expect(net.seen.filter((s) => s.url.endsWith('/messages/send'))).toHaveLength(1);
    await session.close();
  });

  it('hints follow the tool kind for each tool in the set', () => {
    const tools = googleTools(true, { secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), fetch: standIn().fetch }, undefined);
    const byName = Object.fromEntries(tools.map((t) => [t.spec.name, hintsFor(t)]));
    expect(byName.gmail_read).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.gmail_draft).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.gcal_delete).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.drive_search).toMatchObject({ readOnlyHint: true });
  });
});

describe('Tic never gets Google twice', () => {
  it('Codoptic’s own built-in Google is not offered to Tic, so Gmail is never offered twice; a person’s own “google” is (A10)', async () => {
    const { usableByTic } = await import('../../tic/connectors/apps');
    const app = { id: GOOGLE_BUILTIN_NAME, agents: { tic: true, code: true }, state: 'on' } as never;
    expect(usableByTic(app)).toBe(false);
    expect(usableByTic({ id: 'google', agents: { tic: true, code: true }, state: 'on' } as never)).toBe(true);
    expect(usableByTic({ id: 'linear', agents: { tic: true, code: true }, state: 'on' } as never)).toBe(true);
  });
});
