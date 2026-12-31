import { describe, expect, it } from 'vitest';
import { runMakeDocumentCode } from '../tools/documentTools';
import type { CodeAgentContext } from '../tools/context';
import { unsourcedLine } from '@/lib/documents/figureGate';
import { tempDir } from '@/lib/documents/__tests__/fixtures';

const BRIEF = 'A six-slide deck for the council on the Ellery Street garden: 40 families are on the waiting list. The rain tank is funded. The grant closes 12 March. The costs: raised beds $7,200, irrigation $3,400.';
const invented = { kind: 'report', title: 'Ellery Street garden', theme: 'plain', pages: [{ title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March 2025.' }] }] };

function ctxFor(root: string): CodeAgentContext {
  return { root, ledger: new Map(), emitRuntime: async () => undefined, given: () => ({ all: BRIEF, person: BRIEF }) } as unknown as CodeAgentContext;
}

describe('Code Space make_document: figures the person never gave', () => {
  it('names the figure on the first try, and lists it as unsourced on the second', async () => {
    const ctx = ctxFor(await tempDir());
    const input = { action: 'create', name: 'Garden', document: invented };
    const first = await runMakeDocumentCode({ id: 'a', name: 'make_document', input }, ctx);
    expect(first.isError).toBeFalsy();
    expect(first.content).toContain('These were not in the request or in anything you read: "2025"');
    expect(ctx.unsourced?.get('Garden.docx')).toEqual(['2025']);
    const second = await runMakeDocumentCode({ id: 'b', name: 'make_document', input }, ctx);
    expect(second.isError).toBeFalsy();
    expect(second.content).toContain('still not in what the person gave you');
    expect(ctx.unsourced?.get('Garden.docx')).toEqual(['2025']);
    expect(unsourcedLine(ctx.unsourced)).toBe('Check these before you send it, they were not in what you gave me: 2025.');
  });

  it('a context with no given words is not checked', async () => {
    const root = await tempDir();
    const ctx = { root, ledger: new Map(), emitRuntime: async () => undefined } as unknown as CodeAgentContext;
    const result = await runMakeDocumentCode({ id: 'c', name: 'make_document', input: { action: 'create', name: 'Plain', document: invented } }, ctx);
    expect(result.content).not.toContain('not in the request');
    expect(ctx.unsourced).toBeUndefined();
  });
});
