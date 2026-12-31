import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { claimLines, claimsNotGiven } from '../claimGate';
import { cutClaim, unsourcedLine } from '../figureGate';
import type { GivenWords } from '../givenFigures';
import { runMakeDocument, type Drafts, type PageLook } from '../tool';
import { runDocumentRequest, type DocTurn } from '../agentLoop';

const PERSON = 'Write a letter to the grants panel for our community garden. We have run it for three years and 40 families are on the waiting list.';
const given = (person = PERSON, all = person): GivenWords => ({ person, all });

/** The letter from the brief: three sentences the person never said. */
const letter = {
  recipe: 'letter',
  from: 'Jo Smith',
  to: 'Grants Panel',
  subject: 'Community garden grant application',
  greeting: 'Dear Panel',
  paragraphs: [
    'The garden has run for three years with 40 families on the waiting list.',
    'We have a proven track record of running community gardens over the past three years.',
    'Local schools are seeking outdoor classroom space for their students.',
  ],
  enclosed: 'Project budget and community impact summary',
  closing: 'Yours sincerely',
  signature: 'Jo Smith',
};

/** A scripted model: it reads the numbered lines it is sent and names each line that holds one of the phrases. */
function scripted(phrases: string[], seen: ChatMessage[][] = []): TurnStream {
  return async function* (messages) {
    seen.push(messages);
    const lines = (messages[1]?.content ?? '').split('\n').map((l) => /^(\d+)\. (.*)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null);
    const claims = lines.flatMap((m) => phrases.filter((p) => m[2]!.includes(p)).map((p) => ({ line: Number(m[1]), words: p })));
    const calls: ToolCall[] = claims.length ? [{ id: 'c1', name: 'report_claims', input: { verdicts: lines.map((m) => claims.find((c) => c.line === Number(m[1])) ? { ...claims.find((c) => c.line === Number(m[1])), verdict: 'new' } : { line: Number(m[1]), verdict: 'general' }) } }] : [];
    yield { type: 'final', turn: { text: '', toolCalls: calls, stopReason: 'tool_use' } as AssistantTurn } as ChatWithToolsStreamEvent;
  };
}

describe('the lines of a document worth checking', () => {
  it('takes the sentences a letter says, and skips the names, greeting, closing and signature', () => {
    const lines = claimLines(letter, given());
    expect(lines).toContain('We have a proven track record of running community gardens over the past three years.');
    expect(lines).toContain('Local schools are seeking outdoor classroom space for their students.');
    expect(lines).toContain('Project budget and community impact summary');
    expect(lines).not.toContain('Dear Panel');
    expect(lines).not.toContain('Yours sincerely');
    expect(lines).not.toContain('Jo Smith');
    expect(lines).not.toContain('Grants Panel');
  });

  it('leaves out what the person said, what a file read earlier said, short labels and repeats', () => {
    const said = 'The garden has run for three years with 40 families on the waiting list.';
    const read = 'Local schools are seeking outdoor classroom space for their students.';
    const lines = claimLines({ paragraphs: [said, read, 'Two words', 'We have a proven track record.', 'We have a proven track record.'] }, given(`${PERSON} ${said}`, `${PERSON} ${said}\n${read}`));
    expect(lines).toEqual(['We have a proven track record.']);
  });

  it('reads a document model as well as a recipe, and gives at most 80 lines', () => {
    const page = { kind: 'report', title: 'Garden', pages: [{ title: 'Facts', blocks: [{ type: 'table', header: ['Item', 'Cost'], rows: [['Raised garden beds for families', '$7,200']] }] }] };
    expect(claimLines(page, given())).toEqual(['Raised garden beds for families']);
    const many = { paragraphs: Array.from({ length: 120 }, (_, i) => `Claim number ${i} about the garden.`) };
    expect(claimLines(many, given())).toHaveLength(80);
  });
});

describe('the check for claims that were not given', () => {
  it('names both claims of the letter on the first call, from the model that runs the turn', async () => {
    const seen: ChatMessage[][] = [];
    const found = await claimsNotGiven(letter, given(), scripted(['proven track record', 'Local schools are seeking outdoor classroom space'], seen));
    expect(found).toEqual(['proven track record', 'Local schools are seeking outdoor classroom space']);
    expect(seen[0]?.[0]?.content).toContain('document');
  });

  it('asks nothing when every claim is in the person\'s words, and never when the person asked for samples', async () => {
    const seen: ChatMessage[][] = [];
    const said = 'The garden has run for three years with 40 families on the waiting list.';
    const worded = { paragraphs: [said] };
    expect(await claimsNotGiven(worded, given(`${PERSON} ${said}`), scripted(['run for three years'], seen))).toEqual([]);
    expect(seen).toHaveLength(0);
    expect(await claimsNotGiven(letter, given('Make example data for the grants panel letter.'), scripted(['proven track record'], seen))).toEqual([]);
    expect(seen).toHaveLength(0);
  });

  it('is off when what the run was given is longer than 40,000 characters', async () => {
    const seen: ChatMessage[][] = [];
    const long = given(PERSON, `${PERSON}\n${'Read the file. '.repeat(3000)}`);
    expect(long.all.length).toBeGreaterThan(40_000);
    expect(await claimsNotGiven(letter, long, scripted(['proven track record'], seen))).toEqual([]);
    expect(seen).toHaveLength(0);
  });

  it('finds nothing when the model fails, and when the stop signal is already set', async () => {
    const broken: TurnStream = async function* () { yield* [] as ChatWithToolsStreamEvent[]; throw new Error('503'); };
    expect(await claimsNotGiven(letter, given(), broken)).toEqual([]);
    const stop = AbortSignal.abort();
    expect(await claimsNotGiven(letter, given(), scripted(['proven track record']), stop)).toEqual([]);
  });
});

const nothingDrawn: PageLook = async () => ({ pictures: [], partial: 'LibreOffice is not installed' });
const folder = () => mkdtemp(path.join(os.tmpdir(), 'claim-gate-'));
const LETTER = { ...letter, recipe: 'letter' };
const BOTH = ['proven track record', 'Local schools are seeking outdoor classroom space'];
const LETTER_GIVEN = () => given();
const askBoth = () => scripted(BOTH);

describe('make_document with the claim check', () => {
  it('first try: both claims are named once, with the blank option, and the file is still made', async () => {
    const out = await runMakeDocument({ action: 'create', name: 'Grant letter', document: LETTER }, await folder(), nothingDrawn, new Map(), { given: LETTER_GIVEN, ask: askBoth() });
    expect(out.failed).toBeFalsy();
    expect(out.files).toHaveLength(1);
    expect(out.text.match(/These were not in the request/g)).toHaveLength(1);
    expect(out.text).toContain('"proven track record"');
    expect(out.text).toContain('"Local schools are seeking outdoor classroom space"');
    expect(out.text).toContain('put a clear blank such as "[how long the garden has run]" where it goes');
    expect(out.unsourced).toEqual({ file: 'Grant letter.docx', open: BOTH });
  });

  it('second try: what is still there goes to the final line, and the person is not asked again', async () => {
    const drafts: Drafts = new Map();
    const dir = await folder();
    await runMakeDocument({ action: 'create', name: 'Grant letter', document: LETTER }, dir, nothingDrawn, drafts, { given: LETTER_GIVEN, ask: askBoth() });
    const second = await runMakeDocument({ action: 'create', name: 'Grant letter', document: LETTER }, dir, nothingDrawn, drafts, { given: LETTER_GIVEN, ask: askBoth() });
    expect(second.failed).toBeFalsy();
    expect(second.text).toContain('still not in what the person gave you');
    expect(second.text).not.toContain('Send the same document again');
    expect(second.text).not.toContain('clear blank');
    expect(unsourcedLine(new Map([[second.unsourced!.file, second.unsourced!.open]]))).toBe(`Check these before you send it, they were not in what you gave me: ${BOTH.join('; ')}.`);
  });

  it('a change of one page names its claim on the first try', async () => {
    const drafts: Drafts = new Map();
    const dir = await folder();
    const page = { kind: 'report', title: 'Garden', theme: 'plain', pages: [{ title: 'About', blocks: [{ type: 'text', text: 'The garden has run for three years.' }] }] };
    await runMakeDocument({ action: 'create', name: 'Garden', document: page }, dir, nothingDrawn, drafts, { given: LETTER_GIVEN, ask: scripted([]) });
    const out = await runMakeDocument({ action: 'change', name: 'Garden.docx', page: 1, replacement: { title: 'About', blocks: [{ type: 'text', text: 'We have a proven track record of running community gardens.' }] } }, dir, nothingDrawn, drafts, { given: LETTER_GIVEN, ask: askBoth() });
    expect(out.failed).toBeFalsy();
    expect(out.text).toContain('These were not in the request or in anything you read: "proven track record"');
    expect(out.unsourced?.open).toEqual(['proven track record']);
  });

  it('a document whose claims are all in the person\'s words asks nothing and says nothing', async () => {
    const said = 'The garden has run for three years with 40 families on the waiting list.';
    const seen: ChatMessage[][] = [];
    const out = await runMakeDocument({ action: 'create', name: 'Said', document: { kind: 'report', title: 'Garden', theme: 'plain', pages: [{ title: 'Facts', blocks: [{ type: 'text', text: said }] }] } }, await folder(), nothingDrawn, new Map(), { given: () => given(`${PERSON} ${said}`), ask: scripted(['run for three years'], seen) });
    expect(seen).toHaveLength(0);
    expect(out.text).not.toContain('not in the request');
    expect(out.unsourced).toEqual({ file: 'Said.docx', open: [] });
  });

  it('example data requests are not checked', async () => {
    const seen: ChatMessage[][] = [];
    const out = await runMakeDocument({ action: 'create', name: 'Example', document: LETTER }, await folder(), nothingDrawn, new Map(), { given: () => given('Make example data for the grants panel letter.'), ask: scripted(BOTH, seen) });
    expect(seen).toHaveLength(0);
    expect(out.text).not.toContain('not in the request');
  });

  it('a failing or stopped model changes nothing, and the file is still made', async () => {
    const broken: TurnStream = async function* () { yield* [] as ChatWithToolsStreamEvent[]; throw new Error('503'); };
    const failing = await runMakeDocument({ action: 'create', name: 'Broken', document: LETTER }, await folder(), nothingDrawn, new Map(), { given: LETTER_GIVEN, ask: broken });
    expect(failing.failed).toBeFalsy();
    expect(failing.files).toHaveLength(1);
    expect(failing.text).not.toContain('not in the request');
    const stopped = await runMakeDocument({ action: 'create', name: 'Stopped', document: LETTER }, await folder(), nothingDrawn, new Map(), { given: LETTER_GIVEN, ask: askBoth(), signal: AbortSignal.abort() });
    expect(stopped.files).toHaveLength(1);
    expect(stopped.text).not.toContain('not in the request');
  });

  it('a file read earlier in the run counts as given', async () => {
    const read = 'We have a proven track record of running community gardens over the past three years.';
    const out = await runMakeDocument({ action: 'create', name: 'Read', document: LETTER }, await folder(), nothingDrawn, new Map(), { given: () => given(PERSON, `${PERSON}\n${read}`), ask: askBoth() });
    expect(out.text).not.toContain('proven track record');
  });

  it('a figure and a claim give one note, and one list in the final line', async () => {
    const doc = { ...LETTER, paragraphs: [...letter.paragraphs, 'Our budget for the year is $5,000.'] };
    const out = await runMakeDocument({ action: 'create', name: 'Both', document: doc }, await folder(), nothingDrawn, new Map(), { given: LETTER_GIVEN, ask: askBoth() });
    expect(out.text.match(/These were not in the request/g)).toHaveLength(1);
    expect(out.text).toContain('$5,000');
    expect(out.text).toContain('"proven track record"');
    expect(out.unsourced?.open).toEqual(expect.arrayContaining(['$5,000', ...BOTH]));
  });

  it('a near-empty document with one short line stays silent', async () => {
    const near = { kind: 'report', title: 'Garden day', theme: 'plain', pages: [{ title: 'Plan', blocks: [{ type: 'text', text: 'Join us on Saturday.' }] }] };
    const g = given('Make a flyer note for the garden day.');
    expect(claimLines(near, g)).toEqual(['Join us on Saturday.']);
    const out = await runMakeDocument({ action: 'create', name: 'Near empty', document: near }, await folder(), nothingDrawn, new Map(), { given: () => g, ask: scripted([]) });
    expect(out.text).not.toContain('not in the request');
    expect(out.unsourced).toEqual({ file: 'Near empty.docx', open: [] });
  });

  it('cuts a long claim at 80 characters on a word boundary', () => {
    const long = 'We have been running community gardens across the whole of the north side of the city for many years now';
    const cut = cutClaim(long);
    expect(cut.length).toBeLessThanOrEqual(80);
    expect(long.startsWith(cut)).toBe(true);
    expect(long[cut.length]).toBe(' ');
    expect(cutClaim('Short claim here')).toBe('Short claim here');
  });
});

describe('the document-run loop checks claims with the model it is given', () => {
  const call = (id: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', toolCalls: [{ id, name: 'make_document', input }], stopReason: 'tool_use' });
  const done = (text: string): AssistantTurn => ({ text, toolCalls: [], stopReason: 'end_turn' });
  const steps = (turns: AssistantTurn[]): DocTurn => {
    let i = 0;
    return async () => turns[i++] ?? done('Done.');
  };

  it('returns the claims it names as unsourced, using the ask it is given', async () => {
    const asked: number[] = [];
    const ask: TurnStream = async function* (messages, tools, signal) {
      asked.push(messages.length);
      yield* scripted(BOTH)(messages, tools, signal);
    };
    const run = await runDocumentRequest(PERSON, steps([call('a', { action: 'create', name: 'Grant letter', document: LETTER }), done('The letter is ready.')]), await folder(), nothingDrawn, 10, ask);
    expect(run.files).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(run.unsourced.get('Grant letter.docx')).toEqual(BOTH);
  });

  it('without an ask, nothing is checked', async () => {
    const run = await runDocumentRequest(PERSON, steps([call('a', { action: 'create', name: 'Grant letter', document: LETTER }), done('The letter is ready.')]), await folder(), nothingDrawn);
    expect(run.files).toHaveLength(1);
    expect(run.unsourced.get('Grant letter.docx')).toEqual([]);
  });
});
