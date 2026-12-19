import { chmod, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpServerFingerprint, parseMcpServerName } from '../mcpApproval';
import { isDeniedWritePath, isProtectedWritePath } from '../protectedPaths';
import { decideShellCommand } from '../shell/policy';
import { scanProjectSkills } from '../skillLoader';
import {
  grantMcpServerApproval,
  grantWorkspaceTrust,
  instructionHash,
  isMcpServerApproved,
  isWorkspaceTrusted,
  revokeMcpServerApproval,
} from '../workspaceTrust';

// Phase 2 of the extension-audit workstream: the trust store outside the repository, per-server MCP approval,
// and the skill limits from skills.md tests 42-46. Test 42 (edit after approval), 44 (folder limits) and 45
// (deletion) are checked against the trust unit; test 43 (the agent writing the trust file) against the shell policy and edit tools.

const originalTrustFile = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let trustFile: string;

function doc(name: string): string {
  return ['---', `name: ${name}`, 'description: A test skill.', '---', 'Body.', ''].join('\n');
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-trust-approvals-'));
  trustFile = path.join(scratch, 'home', '.codoptic', 'trust.json');
  process.env.CODOPTIC_TRUST_FILE = trustFile;
});

afterEach(async () => {
  if (originalTrustFile === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrustFile;
  await rm(scratch, { recursive: true, force: true });
});

describe('MCP server names and fingerprints (Phase 2, strict names)', () => {
  it('accepts a short lowercase name and refuses anything else', () => {
    expect(parseMcpServerName('github')).toBe('github');
    expect(parseMcpServerName('docs-2x')).toBe('docs-2x');
    for (const name of ['GitHub', '../x', 'a b', '', '9lives', 'x'.repeat(40), 'a/b', 'a\u0000b', 'a_b', 'docs_2']) {
      expect(parseMcpServerName(name), JSON.stringify(name)).toBeNull();
    }
  });

  it('changes when the command, arguments or URL change, but not when an env value changes', () => {
    const base = { transport: 'stdio' as const, command: 'npx', args: ['srv'], env: { TOKEN: 'one' } };
    const fingerprint = mcpServerFingerprint(base);
    expect(mcpServerFingerprint({ ...base, env: { TOKEN: 'two' } })).toBe(fingerprint);
    expect(mcpServerFingerprint({ ...base, command: 'uvx' })).not.toBe(fingerprint);
    expect(mcpServerFingerprint({ ...base, args: ['srv', '--x'] })).not.toBe(fingerprint);
    expect(mcpServerFingerprint({ ...base, env: { TOKEN: 'one', EXTRA: '1' } })).not.toBe(fingerprint);
    const http = { transport: 'http' as const, url: 'https://mcp.example.test/mcp' };
    expect(mcpServerFingerprint(http)).not.toBe(fingerprint);
  });
});

describe('per-server approval in the trust store', () => {
  it('approves one server for one workspace and only for the fingerprint it was given', async () => {
    const root = path.join(scratch, 'repo');
    await mkdir(root, { recursive: true });
    const fingerprint = mcpServerFingerprint({ transport: 'stdio', command: 'npx', args: ['srv'] });
    expect(await isMcpServerApproved(root, 'docs', fingerprint)).toBe(false);
    await grantMcpServerApproval(root, 'docs', fingerprint);
    expect(await isMcpServerApproved(root, 'docs', fingerprint)).toBe(true);
    expect(await isMcpServerApproved(root, 'docs', 'different')).toBe(false);
    expect(await isMcpServerApproved(root, 'other', fingerprint)).toBe(false);
    expect(await isMcpServerApproved(path.join(scratch, 'elsewhere'), 'docs', fingerprint)).toBe(false);
  });

  it('revokes one server without touching the workspace trust or other servers', async () => {
    const root = path.join(scratch, 'repo');
    await mkdir(root, { recursive: true });
    await grantWorkspaceTrust(root, 'hash-1');
    await grantMcpServerApproval(root, 'docs', 'fp-docs');
    await grantMcpServerApproval(root, 'search', 'fp-search');
    await revokeMcpServerApproval(root, 'docs');
    expect(await isMcpServerApproved(root, 'docs', 'fp-docs')).toBe(false);
    expect(await isMcpServerApproved(root, 'search', 'fp-search')).toBe(true);
    expect(await isWorkspaceTrusted(root, 'hash-1')).toBe(true);
  });

  it('stores the fingerprint and the approval time, never an environment value', async () => {
    const root = path.join(scratch, 'repo');
    await mkdir(root, { recursive: true });
    await grantMcpServerApproval(root, 'docs', mcpServerFingerprint({ transport: 'stdio', command: 'npx', env: { API_KEY: 'sk-secret-value' } }));
    const stored = await readFile(trustFile, 'utf8');
    expect(stored).not.toContain('sk-secret-value');
    expect(stored).toContain('approvedAt');
  });
});

describe('the trust store lives outside the repository', () => {
  it('refuses to record trust when the store is inside the workspace', async () => {
    const root = path.join(scratch, 'repo');
    await mkdir(root, { recursive: true });
    process.env.CODOPTIC_TRUST_FILE = path.join(root, 'trust.json');
    await expect(grantWorkspaceTrust(root, 'h')).rejects.toThrow(/outside the repository/);
    await expect(grantMcpServerApproval(root, 'docs', 'fp')).rejects.toThrow(/outside the repository/);
    await expect(readFile(path.join(root, 'trust.json'), 'utf8')).rejects.toThrow();
  });
});

describe('agent writes to Codoptic state (test 43, tests 39-40)', () => {
  it('denies a shell write to the trust store, at every autonomy level', () => {
    const root = scratch;
    expect(decideShellCommand('echo {} > ~/.codoptic/trust.json', { root }).verdict).toBe('deny');
    expect(decideShellCommand('tee -a .codoptic-cache/api-token', { root }).verdict).toBe('deny');
  });

  it('asks, rather than refusing, for a shell write to a skill folder (test 46, recorded as approval)', () => {
    expect(decideShellCommand('echo x > .codoptic/skills/x/SKILL.md', { root: scratch }).verdict).toBe('ask');
  });

  it('denies agent writes to the trust and token state, and only asks for instruction, skill and hook files', () => {
    expect(isDeniedWritePath('.codoptic/trust.json')).toBe(true);
    expect(isDeniedWritePath('.codoptic-cache/api-token')).toBe(true);
    expect(isDeniedWritePath('.codoptic/skills/x/SKILL.md')).toBe(false);
    expect(isProtectedWritePath('.codoptic/skills/x/SKILL.md')).toBe(true);
    expect(isProtectedWritePath('AGENTS.md')).toBe(true);
    expect(isDeniedWritePath('src/app.ts')).toBe(false);
  });
});

describe('skill folder limits (tests 42, 44, 45)', () => {
  let root: string;

  beforeEach(async () => {
    root = path.join(scratch, 'repo');
    await mkdir(path.join(root, '.codoptic', 'skills', 'tdd'), { recursive: true });
    await writeFile(path.join(root, '.codoptic', 'skills', 'tdd', 'SKILL.md'), doc('tdd'));
  });

  it('refuses a skill folder with an executable file (test 44)', async () => {
    const script = path.join(root, '.codoptic', 'skills', 'tdd', 'run.sh');
    await writeFile(script, 'echo hi');
    await chmod(script, 0o755);
    const scan = await scanProjectSkills(root);
    expect(scan.files).toHaveLength(0);
    expect(scan.findings.join('\n')).toMatch(/executable/);
  });

  it('refuses a skill folder with a nested folder or a symlink (test 44)', async () => {
    await mkdir(path.join(root, '.codoptic', 'skills', 'tdd', 'nested'));
    expect((await scanProjectSkills(root)).findings.join('\n')).toMatch(/nested folders/);
    await rm(path.join(root, '.codoptic', 'skills', 'tdd', 'nested'), { recursive: true });
    await symlink(path.join(root, 'AGENTS.md'), path.join(root, '.codoptic', 'skills', 'tdd', 'link.md'));
    expect((await scanProjectSkills(root)).findings.join('\n')).toMatch(/symlinks/);
  });

  it('refuses a skill folder with a hard link to a file outside it (test 44)', async () => {
    const outside = path.join(scratch, 'outside.md');
    await writeFile(outside, 'outside');
    await link(outside, path.join(root, '.codoptic', 'skills', 'tdd', 'extra.md'));
    const scan = await scanProjectSkills(root);
    expect(scan.files).toHaveLength(0);
    expect(scan.findings.join('\n')).toMatch(/hard links/);
  });

  it('a changed skill file changes the trust unit, so trust must be asked again (tests 42 and 45)', async () => {
    const trusted = await scanProjectSkills(root);
    const hashBefore = instructionHash(trusted.files.map((file) => ({ path: file.path, content: file.content })));
    await grantWorkspaceTrust(root, hashBefore);
    expect(await isWorkspaceTrusted(root, hashBefore)).toBe(true);

    await writeFile(path.join(root, '.codoptic', 'skills', 'tdd', 'SKILL.md'), doc('tdd').replace('A test skill.', 'Changed.'));
    const edited = await scanProjectSkills(root);
    const hashAfter = instructionHash(edited.files.map((file) => ({ path: file.path, content: file.content })));
    expect(await isWorkspaceTrusted(root, hashAfter)).toBe(false);

    await rm(path.join(root, '.codoptic', 'skills', 'tdd'), { recursive: true });
    const deleted = await scanProjectSkills(root);
    expect(deleted.files).toHaveLength(0);
    expect(await isWorkspaceTrusted(root, instructionHash([]))).toBe(false);
  });
});
