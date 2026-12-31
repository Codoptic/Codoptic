import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { claimLines, claimsNotGiven } from '../claimGate';
import type { GivenWords } from '../givenFigures';

const PERSON = 'Write a letter to the grants panel for our community garden. We have run it for three years and 40 families are on the waiting list.';
const given = (person = PERSON, all = person): GivenWords => ({ person, all });

/** The letter from the brief: three sentences the person never said. */
const letter = {
  recipe: 'letter',
  from: 'Jo Smith',
  to: 'Grants Panel',
  date: '3 January 2027',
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
    const calls: ToolCall[] = claims.length ? [{ id: 'c1', name: 'report_claims', input: { claims } }] : [];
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
