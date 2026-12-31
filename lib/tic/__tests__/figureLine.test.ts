import { describe, expect, it } from 'vitest';
import { tempDir } from '@/lib/documents/__tests__/fixtures';
import { makeDocumentTicTool } from '@/lib/documents/ticTool';
import { runTic, type TicDeps } from '../loop';
import { firstTic, readThread } from '../store';
import { call, clock, scripted, turn, useStateDir } from './adversary-harness';
import type { ToolContext } from '../tool';

useStateDir();

/** The claim check (documents/claimGate.ts) asks this same model with report_claims: it names nothing, and does not use up a scripted turn. */
const noClaims = (model: TicDeps['model']): TicDeps['model'] => (messages, specs, facts, signal) => (specs.some((spec) => spec.name === 'report_claims') ? Promise.resolve(turn('')) : model(messages, specs, facts, signal));

const BRIEF = 'A six-slide deck for the council on the Ellery Street garden: 40 families are on the waiting list. The rain tank is funded. The grant closes 12 March. The costs: raised beds $7,200, irrigation $3,400.';
const invented = { kind: 'report', title: 'Ellery Street garden', theme: 'plain', pages: [{ title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March 2025.' }] }] };
const input = { action: 'create', name: 'Garden', document: invented };

describe('Tic: figures the person never gave', () => {
  it('the final answer ends with one plain line once the second try still holds them, and the stored thread keeps no extra field', async () => {
    const folder = await tempDir();
    const tic = await firstTic();
    const t = clock();
    const model = scripted([turn('', [call('a', 'make_document', input)]), turn('', [call('b', 'make_document', input)]), turn('The garden deck is ready.')]);
    const entry = await runTic(tic.id, { text: BRIEF, via: 'phone' }, { tools: [makeDocumentTicTool(folder)], model: noClaims(model.model), now: t.now }, new AbortController().signal);
    expect(entry?.text).toBe('The garden deck is ready.\n\nCheck these before you send it, they were not in what you gave me: 2025.');
    const thread = await readThread(tic.id);
    expect(thread.some((e) => e.text.includes('Check these before you send it'))).toBe(true);
    expect(thread.some((e) => 'unsourced' in e)).toBe(false);
    expect(thread.find((e) => e.toolCallId === 'a')?.text).toContain('These were not in the request or in anything you read: "2025"');
    expect(thread.find((e) => e.toolCallId === 'b')?.text).toContain('still not in what the person gave you');
  });

  it('no line is added when the file has no figure the person did not give', async () => {
    const folder = await tempDir();
    const tic = await firstTic();
    const t = clock();
    const clean = { kind: 'report', title: 'Garden', theme: 'plain', pages: [{ title: 'Costs', blocks: [{ type: 'text', text: 'Raised beds cost $7,200 and irrigation $3,400.' }] }] };
    const model = scripted([turn('', [call('a', 'make_document', { action: 'create', name: 'Costs', document: clean })]), turn('The costs file is ready.')]);
    const entry = await runTic(tic.id, { text: BRIEF, via: 'phone' }, { tools: [makeDocumentTicTool(folder)], model: noClaims(model.model), now: t.now }, new AbortController().signal);
    expect(entry?.text).toBe('The costs file is ready.');
  });

  it('the line is there too when the model ignores the note and does not try again', async () => {
    const folder = await tempDir();
    const tic = await firstTic();
    const t = clock();
    const model = scripted([turn('', [call('a', 'make_document', input)]), turn('The garden deck is ready.')]);
    const entry = await runTic(tic.id, { text: BRIEF, via: 'phone' }, { tools: [makeDocumentTicTool(folder)], model: noClaims(model.model), now: t.now }, new AbortController().signal);
    expect(entry?.text).toContain('they were not in what you gave me: 2025.');
  });

  it('the tool outcome carries what the file holds on every try', async () => {
    const folder = await tempDir();
    const tool = makeDocumentTicTool(folder);
    const context = { ticId: 'tic_figures', via: 'phone', signal: new AbortController().signal, given: () => ({ all: BRIEF, person: BRIEF }) } as ToolContext;
    const first = await tool.run(input, context);
    expect(first.unsourced?.open).toEqual(['2025']);
    expect(first.text).toContain('"2025"');
    const second = await tool.run(input, context);
    expect(second.unsourced?.open).toEqual(['2025']);
    expect(second.failed).toBeFalsy();
  });
});
