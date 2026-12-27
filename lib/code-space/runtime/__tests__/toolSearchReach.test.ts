import { describe, expect, it } from 'vitest';
import { codeModeToolSpecs, firstSentence, formatOnDemandToolCatalog, isLoadableTool } from '../tools/specs';

// F5: the prompt names tool_search when MCP names overflow, so the model must be able to load and call it, and it is not offered otherwise.
describe('tool_search reachability', () => {
  it('is offered only once loaded, and load_tools can load it', () => {
    expect(codeModeToolSpecs(new Set()).map((spec) => spec.name)).not.toContain('tool_search');
    expect(codeModeToolSpecs(new Set(['tool_search'])).map((spec) => spec.name)).toContain('tool_search');
    expect(isLoadableTool('tool_search')).toBe(true);
  });

  it('is named in the prompt only when MCP names overflow, and the prompt says how to load it', () => {
    const many = Array.from({ length: 200 }, (_v, i) => `mcp__big__tool_${i}_${'x'.repeat(20)}`);
    expect(formatOnDemandToolCatalog(many)).toMatch(/and \d+ more \(load tool_search with load_tools to find them\)/);
    expect(formatOnDemandToolCatalog([])).not.toMatch(/tool_search/);
  });
});

// F7: an on-demand tool shows its operations in whole words, so the model learns what lsp can do before loading it.
describe('on-demand catalogue wording', () => {
  it('keeps the operations of lsp in whole words, and never cuts a word', () => {
    const catalogue = formatOnDemandToolCatalog();
    expect(catalogue).toContain('symbols across the project (workspace_symbols, with query).');
    for (const line of catalogue.split('\n')) if (line.endsWith('…')) expect(line.slice(0, -1)).toMatch(/\S$/);
  });
});

describe('firstSentence', () => {
  it('cuts a sentence that is too long at a word boundary', () => {
    const cut = firstSentence(`${'lookup '.repeat(60)}end.`);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut.slice(0, -1).endsWith('lookup')).toBe(true);
  });
});

// F8: the catalogue says in one plain sentence when to use wait_for and when to use monitor.
describe('wait_for and monitor guidance', () => {
  it('says when to use each', async () => {
    const { CODE_MODE_TOOL_SPECS } = await import('../tools/specs');
    const text = (name: string) => CODE_MODE_TOOL_SPECS.find((spec) => spec.name === name)?.description ?? '';
    expect(text('wait_for')).toContain('Use wait_for when you have nothing to do until something finishes or a time passes.');
    expect(text('monitor')).toContain('Use monitor when you keep working and want new output from a job or file as it arrives.');
  });
});
