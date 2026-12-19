import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerMcpServerApproval, isMcpApprovalPrompt, mcpApprovalPromptId, requestMcpServerApproval, unapprovedMcpServers } from '../mcp/approvalPrompt';
import { loadMcpServers } from '../mcp/configFile';
import { getParkedToolCall } from '../pendingToolApproval';
import { mcpServerFingerprint } from '../mcpApproval';
import { isMcpServerApproved } from '../workspaceTrust';

// MCP audit F24: an MCP server is approved by the user through the approval route, for the exact configuration shown.
// The model cannot raise or answer the question, and a changed configuration is refused.

let scratch: string;
let root: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-prompt-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  process.env.CODOPTIC_MCP_TOKEN_STORE = path.join(scratch, 'home', 'mcp-tokens.json');
  await writeFile(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { docs: { command: process.execPath, args: ['server.mjs'] } } }));
});

afterEach(async () => {
  delete process.env.CODOPTIC_TRUST_FILE;
  delete process.env.CODOPTIC_MCP_TOKEN_STORE;
  await rm(scratch, { recursive: true, force: true });
});

describe('the MCP server approval question (F24)', () => {
  it('is raised for an unapproved server, with its configuration card and no tool list', async () => {
    const pending = await unapprovedMcpServers(root);
    expect(pending.map((item) => item.spec.name)).toEqual(['docs']);
    expect(pending[0]!.card).toContain('Command:');
    const emitRuntime = vi.fn(async () => undefined);
    const raised = await requestMcpServerApproval({ root, spec: pending[0]!.spec, card: pending[0]!.card, emitRuntime });
    expect(raised).toBe(true);
    const toolCallId = mcpApprovalPromptId(root, 'docs', mcpServerFingerprint(pending[0]!.spec));
    expect(getParkedToolCall(toolCallId)?.name).toBe('approve_mcp_server');
    expect(emitRuntime).toHaveBeenCalledWith('tool.approval.required', expect.objectContaining({ tool: 'approve_mcp_server' }));
    await answerMcpServerApproval(toolCallId, 'rejected');
  });

  it('is asked once for the same configuration', async () => {
    const spec = (await loadMcpServers(root)).servers[0]!;
    const emitRuntime = vi.fn(async () => undefined);
    expect(await requestMcpServerApproval({ root, spec, card: '', emitRuntime })).toBe(true);
    expect(await requestMcpServerApproval({ root, spec, card: '', emitRuntime })).toBe(false);
    await answerMcpServerApproval(mcpApprovalPromptId(root, 'docs', mcpServerFingerprint(spec)), 'rejected');
  });

  it('grants approval for the configuration that was shown, and only that one', async () => {
    const spec = (await loadMcpServers(root)).servers[0]!;
    await requestMcpServerApproval({ root, spec, card: '', emitRuntime: async () => undefined });
    const id = mcpApprovalPromptId(root, 'docs', mcpServerFingerprint(spec));
    expect(await answerMcpServerApproval(id, 'approved')).toEqual({ ok: true });
    expect(await isMcpServerApproved(root, 'docs', mcpServerFingerprint(spec))).toBe(true);
  });

  it('refuses approval when the configuration changed after the question was shown', async () => {
    const spec = (await loadMcpServers(root)).servers[0]!;
    await requestMcpServerApproval({ root, spec, card: '', emitRuntime: async () => undefined });
    const id = mcpApprovalPromptId(root, 'docs', mcpServerFingerprint(spec));
    await writeFile(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { docs: { command: process.execPath, args: ['other.mjs'] } } }));
    expect(await answerMcpServerApproval(id, 'approved')).toEqual({ ok: false, reason: 'changed' });
    expect(await isMcpServerApproved(root, 'docs', mcpServerFingerprint(spec))).toBe(false);
  });

  it('records a rejection without any grant', async () => {
    const spec = (await loadMcpServers(root)).servers[0]!;
    await requestMcpServerApproval({ root, spec, card: '', emitRuntime: async () => undefined });
    const id = mcpApprovalPromptId(root, 'docs', mcpServerFingerprint(spec));
    expect(await answerMcpServerApproval(id, 'rejected')).toEqual({ ok: false, reason: 'rejected' });
    expect(await isMcpServerApproved(root, 'docs', mcpServerFingerprint(spec))).toBe(false);
  });

  it('treats a question that is not waiting as nothing to answer', async () => {
    expect(await answerMcpServerApproval('mcp:not-raised', 'approved')).toEqual({ ok: false, reason: 'not_waiting' });
  });

  it('is a name no tool uses, so the model cannot create or answer it through a tool call', () => {
    expect(isMcpApprovalPrompt('approve_mcp_server')).toBe(true);
    expect(isMcpApprovalPrompt('mcp__docs__echo')).toBe(false);
  });
});
