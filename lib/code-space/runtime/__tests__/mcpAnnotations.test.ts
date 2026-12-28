import { describe, expect, it } from 'vitest';
import { annotationPhrases, mcpToolReadsOnly, readAnnotations } from '../mcp/annotations';
import { mcpToolChangeCard } from '../mcp/approvalPrompt';

// M4: a server's tool annotations are shown on the approval card as its own claim. They never grant anything.

describe('tool annotations', () => {
  it('keeps only the three boolean hints and drops anything else', () => {
    expect(readAnnotations({ readOnlyHint: true, destructiveHint: 'yes', extra: 1 })).toEqual({ readOnlyHint: true });
    expect(readAnnotations(undefined)).toEqual({});
    expect(readAnnotations('readOnlyHint')).toEqual({});
  });

  it('says in plain words what the server claims', () => {
    expect(annotationPhrases({ readOnlyHint: true })).toEqual(['says it only reads']);
    expect(annotationPhrases({ destructiveHint: true, openWorldHint: true })).toEqual(['may delete or change things', 'reaches other services']);
    // A tool that says it only reads is not also described as deleting.
    expect(annotationPhrases({ readOnlyHint: true, destructiveHint: true })).toEqual(['says it only reads']);
    expect(annotationPhrases({})).toEqual([]);
  });

  it('treats a tool as a read only when the server said so and did not also say it may delete', () => {
    expect(mcpToolReadsOnly({ readOnlyHint: true })).toBe(true);
    expect(mcpToolReadsOnly({ readOnlyHint: true, destructiveHint: true })).toBe(false);
    expect(mcpToolReadsOnly({ destructiveHint: true })).toBe(false);
    expect(mcpToolReadsOnly({})).toBe(false);
    expect(mcpToolReadsOnly(undefined)).toBe(false);
  });


  it('shows the claims on the held-tool card, labelled as the server own', () => {
    const card = mcpToolChangeCard(
      { name: 'docs', transport: 'stdio', command: 'x', args: [], env: {}, scope: 'project', timeoutMs: 1000 } as never,
      [{ server: 'docs', tool: 'wipe', kind: 'new', description: 'Removes a page', pin: 'p', annotations: { destructiveHint: true } }],
    );
    expect(card).toContain('- wipe (new): Removes a page [the server may delete or change things]');
  });

  it('shows no claim when the server gave no annotations', () => {
    const card = mcpToolChangeCard(
      { name: 'docs', transport: 'stdio', command: 'x', args: [], env: {}, scope: 'project', timeoutMs: 1000 } as never,
      [{ server: 'docs', tool: 'find', kind: 'new', description: 'Finds a page', pin: 'p' }],
    );
    expect(card).toContain('- find (new): Finds a page');
    expect(card).not.toContain('[the server');
  });
});
