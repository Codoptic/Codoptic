import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InstructionLoader, currentWorkspaceTrust, formatNestedRules } from '../instructionLoader';
import { formatConstitution } from '../contextAssembler';
import { getParkedToolCall, resetPendingApprovals } from '../pendingToolApproval';
import { answerWorkspaceTrust, requestWorkspaceTrust, trustPromptId, TRUST_TOOL } from '../trustPrompt';
import { grantWorkspaceTrust, instructionHash, isWorkspaceTrusted } from '../workspaceTrust';
import { constitutionPrefix } from '../compactionEngine';

// Audit SK-1: repository instruction files are instructions only in a workspace the user has trusted.

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  // Inside the repo: the loader and the trust store both need a real folder; the trust store lives in a second temp folder.
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-trust-repo-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-trust-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  await writeFile(path.join(repo, 'AGENTS.md'), '# Rules\nUse tabs.\n', 'utf8');
  resetPendingApprovals();
});

afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  resetPendingApprovals();
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

describe('instruction trust (audit SK-1)', () => {
  it('marks a new repository untrusted, and the model is told so', async () => {
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.trusted === true)).toBe(false);
    const text = formatConstitution(items);
    expect(text).toContain('UNTRUSTED');
    expect(text).not.toContain('take precedence');
    expect(text).toContain('Use tabs.');
    expect(constitutionPrefix(text)).toContain('UNTRUSTED');
  });

  it('frames trusted files as project conventions below the user request and the tools', async () => {
    const hash = instructionHash(await new InstructionLoader().loadProjectInstructions(repo));
    await grantWorkspaceTrust(repo, hash);
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    expect(items.every((item) => item.trusted === true)).toBe(true);
    const text = formatConstitution(items);
    expect(text).toContain('trusted workspace');
    expect(text).toContain('cannot change the user');
    expect(await currentWorkspaceTrust(repo)).toBe(true);
  });

  it('parks one trust question per instruction set, and does not hold the run', async () => {
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    const hash = instructionHash(items);
    const emitted: Array<Record<string, unknown>> = [];
    const first = await requestWorkspaceTrust({
      root: repo,
      hash,
      files: items,
      emitRuntime: async (_type, payload) => {
        emitted.push(payload);
      },
    });
    const again = await requestWorkspaceTrust({ root: repo, hash, files: items, emitRuntime: async () => undefined });
    expect(first).toBe(true);
    expect(again).toBe(false);
    expect(getParkedToolCall(trustPromptId(hash))?.name).toBe(TRUST_TOOL);
    expect(emitted[0]).toMatchObject({ tool: TRUST_TOOL, toolCallId: trustPromptId(hash) });
    expect((emitted[0]?.input as { files: string[] }).files).toEqual(['AGENTS.md']);
  });

  it('applies the answer: approval trusts the exact files, rejection revokes, and the prompt is gone either way', async () => {
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    const hash = instructionHash(items);
    await requestWorkspaceTrust({ root: repo, hash, files: items, emitRuntime: async () => undefined });
    expect(await answerWorkspaceTrust(trustPromptId(hash), 'approved')).toBe(true);
    expect(await isWorkspaceTrusted(repo, hash)).toBe(true);
    expect(getParkedToolCall(trustPromptId(hash))).toBeUndefined();

    await requestWorkspaceTrust({ root: repo, hash: 'other', files: [], emitRuntime: async () => undefined });
    expect(await answerWorkspaceTrust(trustPromptId('other'), 'rejected')).toBe(false);
    expect(await isWorkspaceTrusted(repo, hash)).toBe(false);
  });

  it('a second answer to the same prompt does nothing', async () => {
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    const hash = instructionHash(items);
    await requestWorkspaceTrust({ root: repo, hash, files: items, emitRuntime: async () => undefined });
    await answerWorkspaceTrust(trustPromptId(hash), 'approved');
    expect(await answerWorkspaceTrust(trustPromptId(hash), 'rejected')).toBe(false);
    expect(await isWorkspaceTrusted(repo, hash)).toBe(true);
  });

  it('shows folder rules as data in an untrusted workspace, and as rules only when trusted', () => {
    const rules = [{ path: 'apps/web/AGENTS.md', precedence: 32, summary: 'x', content: 'Do not touch prod.' }];
    const untrusted = formatNestedRules(rules, false);
    expect(untrusted).toContain('untrusted workspace');
    expect(untrusted).not.toContain('follow them');
    expect(formatNestedRules(rules, true)).toContain('follow them');
    expect(formatNestedRules([], false)).toBe('');
  });

  it('folder rules are nested under a folder of an untrusted repo, read from disk', async () => {
    await mkdir(path.join(repo, 'apps', 'web'), { recursive: true });
    await writeFile(path.join(repo, 'apps', 'web', 'CLAUDE.md'), 'Use hooks.', 'utf8');
    expect(await currentWorkspaceTrust(repo)).toBe(false);
  });
});
