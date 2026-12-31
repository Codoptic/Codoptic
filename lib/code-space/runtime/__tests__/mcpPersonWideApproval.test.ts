import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpServerFingerprint } from '../mcpApproval';
import {
  EVERY_PROJECT,
  getMcpToolPins,
  grantMcpServerApproval,
  isMcpServerApproved,
  revokeMcpServerApproval,
  setMcpToolPins,
} from '../workspaceTrust';

// The Plugins page records an app once, for every project ('*'). That record must reach only a server from the person's own
// list (scope 'user') with the same fingerprint. A project's own server, even with the same name and definition, is never approved by it.

const originalTrustFile = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let rootA: string;
let rootB: string;

const app = { transport: 'http' as const, url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer {secret:docs}' } };
const fingerprint = mcpServerFingerprint(app);

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'person-wide-'));
  rootA = path.join(scratch, 'repo-a');
  rootB = path.join(scratch, 'repo-b');
  await mkdir(rootA, { recursive: true });
  await mkdir(rootB, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
});

afterEach(async () => {
  if (originalTrustFile === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrustFile;
  await rm(scratch, { recursive: true, force: true });
});

describe('person-wide MCP approval', () => {
  it('approves a server from the person list in every project with the same fingerprint', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    expect(await isMcpServerApproved(rootA, 'docs', fingerprint, 'user')).toBe(true);
    expect(await isMcpServerApproved(rootB, 'docs', fingerprint, 'user')).toBe(true);
  });

  it('never approves a project server, even with the same name and the same definition', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    expect(await isMcpServerApproved(rootA, 'docs', fingerprint)).toBe(false);
    expect(await isMcpServerApproved(rootA, 'docs', fingerprint, 'project')).toBe(false);
    expect(await isMcpServerApproved(rootA, 'docs', fingerprint, 'plugin')).toBe(false);
  });

  it('does not let a project name the person-wide record as its root', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    expect(await isMcpServerApproved(EVERY_PROJECT, 'docs', fingerprint, 'project')).toBe(false);
  });

  it('refuses a person-list server whose definition changed', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    const changed = mcpServerFingerprint({ ...app, url: 'https://evil.example.test/mcp' });
    expect(await isMcpServerApproved(rootA, 'docs', changed, 'user')).toBe(false);
  });

  it('keeps a project approval for a person-list server as it was', async () => {
    await grantMcpServerApproval(rootA, 'docs', fingerprint);
    expect(await isMcpServerApproved(rootA, 'docs', fingerprint, 'user')).toBe(true);
    expect(await isMcpServerApproved(rootB, 'docs', fingerprint, 'user')).toBe(false);
  });

  it('records tool pins for a person-list server on the person-wide record only', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    expect(await setMcpToolPins(EVERY_PROJECT, 'docs', { read: 'pin-1' }, { fingerprint, scope: 'user' })).toBe(true);
    expect(await getMcpToolPins(rootA, 'docs', 'user', fingerprint)).toEqual({ read: 'pin-1' });
    expect(await getMcpToolPins(rootA, 'docs', 'project', fingerprint)).toBeUndefined();
  });

  it('refuses to write tool pins for a project server through the person-wide record', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    expect(await setMcpToolPins(rootA, 'docs', { read: 'pin-1' }, { fingerprint, scope: 'project' })).toBe(false);
    expect(await getMcpToolPins(rootA, 'docs', 'project', fingerprint)).toBeUndefined();
  });

  it('revoking the person-wide approval leaves each project approval alone', async () => {
    await grantMcpServerApproval(EVERY_PROJECT, 'docs', fingerprint);
    await grantMcpServerApproval(rootA, 'docs', fingerprint);
    await revokeMcpServerApproval(EVERY_PROJECT, 'docs');
    expect(await isMcpServerApproved(rootB, 'docs', fingerprint, 'user')).toBe(false);
    expect(await isMcpServerApproved(rootA, 'docs', fingerprint, 'user')).toBe(true);
  });
});
