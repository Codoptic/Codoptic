// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mcpWorkspaceTrusted } from '../mcp/runtime';

// Live probe P37: a project with an mcp.json and no instruction file (no AGENTS.md, no CLAUDE.md) never started its server.
// The server's own approval card was raised and answered, but the run asked "is a trusted instruction file loaded?" and an empty
// list is never trusted, so nothing started and nothing said why. With no instruction file there is nothing to trust; the
// per-server approval, bound to the exact configuration, is the gate.

describe('mcpWorkspaceTrusted', () => {
  it('is true when the workspace has no instruction files, so an approved server can start', () => {
    expect(mcpWorkspaceTrusted([])).toBe(true);
  });

  it('is true when every instruction file is trusted', () => {
    expect(mcpWorkspaceTrusted([{ trusted: true }, { trusted: true }])).toBe(true);
  });

  it('is false while any instruction file is untrusted, as before (F15)', () => {
    expect(mcpWorkspaceTrusted([{ trusted: false }])).toBe(false);
    expect(mcpWorkspaceTrusted([{ trusted: true }, { trusted: undefined }])).toBe(false);
  });
});
