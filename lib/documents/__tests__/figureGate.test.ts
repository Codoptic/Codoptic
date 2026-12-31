import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers/types';
import { runMakeDocument, type Drafts, type PageLook } from '../tool';
import { runDocumentRequest, type DocTurn } from '../agentLoop';
import { givenOfMessages } from '../givenWords';
import { describeFinding, figureGate, unsourcedLine } from '../figureGate';

const nothingDrawn: PageLook = async () => ({ pictures: [], partial: 'LibreOffice is not installed' });
const BRIEF = 'A six-slide deck for the council on the Ellery Street garden: 40 families are on the waiting list. The rain tank is funded. The grant closes 12 March. The costs: raised beds $7,200, irrigation $3,400.';
const given = { all: BRIEF, person: BRIEF };

/** A one-page report that states a year the brief does not give. */
const invented = { kind: 'report', title: 'Ellery Street garden', theme: 'plain', pages: [{ title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March 2025.' }] }] };
/** The same page with the year taken out. */
const corrected = { kind: 'report', title: 'Ellery Street garden', theme: 'plain', pages: [{ title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March.' }] }] };

async function folder(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'figure-gate-'));
}

describe('make_document with the figure check', () => {
  it('first try: the file is made, and the reply names each figure once and says how to fix it', async () => {
    const drafts: Drafts = new Map();
    const out = await runMakeDocument({ action: 'create', name: 'Garden', document: invented }, await folder(), nothingDrawn, drafts, { given: () => given });
    expect(out.failed).toBeFalsy();
    expect(out.files).toHaveLength(1);
    expect(out.text).toContain('These were not in the request or in anything you read: "2025". Send the same document again without them');
    expect(out.unsourced).toEqual({ file: 'Garden.docx', open: ['2025'] });
  });

  it('second try with the same figure: the file is still made, nothing is refused, and the outcome carries it as unsourced', async () => {
    const drafts: Drafts = new Map();
    const dir = await folder();
    await runMakeDocument({ action: 'create', name: 'Garden', document: invented }, dir, nothingDrawn, drafts, { given: () => given });
    const out = await runMakeDocument({ action: 'create', name: 'Garden', document: invented }, dir, nothingDrawn, drafts, { given: () => given });
    expect(out.failed).toBeFalsy();
    expect(out.files).toHaveLength(1);
    expect(out.text).toContain('still not in what the person gave you');
    expect(out.text).toContain('must be checked before they send it');
    expect(out.unsourced).toEqual({ file: 'Garden.docx', open: ['2025'] });
  });

  it('a second try without the figure: no note and nothing unsourced', async () => {
    const drafts: Drafts = new Map();
    const dir = await folder();
    await runMakeDocument({ action: 'create', name: 'Garden', document: invented }, dir, nothingDrawn, drafts, { given: () => given });
    const out = await runMakeDocument({ action: 'create', name: 'Garden', document: corrected }, dir, nothingDrawn, drafts, { given: () => given });
    expect(out.failed).toBeFalsy();
    expect(out.text).not.toContain('not in the request');
    expect(out.text).not.toContain('still not');
    expect(out.unsourced).toEqual({ file: 'Garden.docx', open: [] });
  });

  it('a change of one page with a new figure gets the first-try note, then the second-try outcome', async () => {
    const drafts: Drafts = new Map();
    const dir = await folder();
    await runMakeDocument({ action: 'create', name: 'Garden', document: corrected }, dir, nothingDrawn, drafts, { given: () => given });
    const replacement = { title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March 2025.' }] };
    const first = await runMakeDocument({ action: 'change', name: 'Garden.docx', page: 1, replacement }, dir, nothingDrawn, drafts, { given: () => given });
    expect(first.failed).toBeFalsy();
    expect(first.text).toContain('These were not in the request or in anything you read: "2025"');
    expect(first.unsourced?.open).toEqual(['2025']);
    const second = await runMakeDocument({ action: 'change', name: 'Garden.docx', page: 1, replacement }, dir, nothingDrawn, drafts, { given: () => given });
    expect(second.unsourced?.open).toEqual(['2025']);
    const put = await runMakeDocument({ action: 'change', name: 'Garden.docx', page: 1, replacement: { title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March.' }] } }, dir, nothingDrawn, drafts, { given: () => given });
    expect(put.unsourced?.open).toEqual([]);
  });

  it('a file with no given words passed in is not checked', async () => {
    const out = await runMakeDocument({ action: 'create', name: 'Plain', document: invented }, await folder(), nothingDrawn, new Map());
    expect(out.text).not.toContain('not in the request');
    expect(out.unsourced).toBeUndefined();
  });

  it('the check is off when the person asked for samples, an estimate or a template', async () => {
    for (const ask of ['Make a sample deck with example figures.', 'Give me a rough estimate of the costs.', 'Use the council template.']) {
      const out = await runMakeDocument({ action: 'create', name: 'Asked', document: invented }, await folder(), nothingDrawn, new Map(), { given: () => ({ all: BRIEF + ' ' + ask, person: ask }) });
      expect(out.text).not.toContain('not in the request');
    }
  });

  it('a figure marked (estimate) beside it is not a finding', async () => {
    const marked = { kind: 'report', title: 'Garden', theme: 'plain', pages: [{ title: 'Dates', blocks: [{ type: 'text', text: 'The grant closes 12 March 2025 (estimate).' }] }] };
    const out = await runMakeDocument({ action: 'create', name: 'Marked', document: marked }, await folder(), nothingDrawn, new Map(), { given: () => given });
    expect(out.text).not.toContain('not in the request');
  });
});

describe('the figure gate', () => {
  it('describes a table row by its label, and a page by its place', () => {
    expect(describeFinding({ figure: '$2,100', where: 'Soil and compost', sentence: '' })).toBe('$2,100 (Soil and compost)');
    expect(describeFinding({ figure: '2025', where: 'page 1', sentence: '' })).toBe('2025');
  });

  it('gives nothing when there is nothing to check, and the final line is empty when nothing is open', () => {
    expect(figureGate(corrected, given, true)).toEqual({ note: '', unsourced: [] });
    // A time on the line above a street is not a street number.
    const said = 'Open day, Saturday 14 February 2027 at 9am, Ellery Street';
    expect(figureGate({ pages: [{ title: 'Open day', blocks: [{ type: 'text', text: 'Saturday 14 February 2027 • 9:00 AM\nEllery Street' }] }] }, { all: said, person: said }, true).unsourced).toEqual([]);
    expect(unsourcedLine(new Map())).toBe('');
    expect(unsourcedLine(new Map([['a.docx', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']]]))).toContain('a5; a6; and 2 more.');
    expect(unsourcedLine(new Map([['a.docx', ['2025', '2025']], ['b.docx', []]]))).toBe('Check these before you send it, they were not in what you gave me: 2025.');
  });
});

describe('the line under the answer', () => {
  it('names only what the answer itself did not', () => {
    const open = new Map([['Report.docx', ['$2,800 (Soil)', 'June 30']]]);
    expect(unsourcedLine(open, 'Soil at $2,800 is my estimate.')).toBe('Check these before you send it, they were not in what you gave me: June 30.');
    expect(unsourcedLine(open, 'I added $2,800 for soil and the date June 30.')).toBe('');
  });
});

describe('the document-run loop (agentLoop)', () => {
  const call = (id: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', toolCalls: [{ id, name: 'make_document', input }], stopReason: 'tool_use' });
  const done = (text: string): AssistantTurn => ({ text, toolCalls: [], stopReason: 'end_turn' });

  it('sends the figure list back on the second try and returns it in unsourced', async () => {
    const turns: AssistantTurn[] = [call('a', { action: 'create', name: 'Garden', document: invented }), call('b', { action: 'create', name: 'Garden', document: invented }), done('The file is ready.')];
    const seen: ChatMessage[][] = [];
    let i = 0;
    const turn: DocTurn = async (messages) => {
      seen.push(messages.map((m) => ({ ...m })));
      return turns[i++]!;
    };
    const run = await runDocumentRequest(BRIEF, turn, await folder(), nothingDrawn);
    expect(run.calls).toBe(2);
    expect([...run.unsourced]).toEqual([['Garden.docx', ['2025']]]);
    expect(run.final).toBe('The file is ready.');
    const last = seen[seen.length - 1] ?? [];
    const results = last.filter((m) => m.role === 'tool').flatMap((m) => m.toolResults ?? []);
    expect(results.find((r) => r.toolCallId === 'a')?.content).toContain('"2025"');
    expect(results.find((r) => r.toolCallId === 'b')?.content).toContain('still not in what the person gave you');
  });

  it('gives the run its own words and its tool results, never the model’s own text or its make_document results', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'Today is 31 December 2026 and the year is 2031.' },
      { role: 'user', content: BRIEF },
      { role: 'assistant', content: 'I will use 2040.', toolCalls: [{ id: 'a', name: 'make_document', input: { action: 'create', document: invented } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'a', content: 'Made Garden.docx with 1999 pages.' }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'r', name: 'make_document', input: { action: 'read', path: 'brief.docx' } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'r', content: 'Closing date: 3 May 2027.' }] },
    ];
    const got = givenOfMessages(messages);
    expect(got.person).toBe(BRIEF);
    expect(got.all).toContain('3 May 2027');
    expect(got.all).not.toContain('2040');
    expect(got.all).not.toContain('1999');
    expect(got.all).not.toContain('2031');
  });
});
