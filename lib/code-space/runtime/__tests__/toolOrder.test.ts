import { describe, expect, it } from 'vitest';
import { codeModeToolSpecs } from '../tools/specs';

// The offered tool list is part of the cached prompt prefix: loading a tool must not move the tools already offered.

describe('the offered tool list', () => {
  it('keeps the core tools in the same order when a tool is loaded', () => {
    const before = codeModeToolSpecs(new Set()).map((spec) => spec.name);
    const after = codeModeToolSpecs(new Set(['lsp'])).map((spec) => spec.name);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toContain('lsp');
  });

  it('lists the same tools in the same order on every call', () => {
    const loaded = new Set(['lsp', 'job_list']);
    expect(codeModeToolSpecs(loaded).map((spec) => spec.name)).toEqual(codeModeToolSpecs(new Set(['job_list', 'lsp'])).map((spec) => spec.name));
  });
});
