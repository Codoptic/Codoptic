import { describe, expect, it } from 'vitest';
import { proposalFromInput, proposeNumberGoal, type AskProposal } from '@/lib/improve/propose';

/**
 * The model is SCRIPTED here: each sentence has a fixed answer (a tool input, or no tool call). These tests check the code around
 * the model: the card that comes out, and that a tool input the schema refuses gives no card. They do not test the real model's judgement.
 */
const bench = { command: 'npm run bench', ruleKind: 'line', pattern: 'time: ([0-9.]+) ms', direction: 'lower', reason: 'Make the bench faster, read from its time line.' };
const LEADS: Record<string, Record<string, unknown>> = {
  'make the build faster, measure with npm run bench': bench,
  'make the bench faster, measure it with the time field from npm run bench': bench,
  'cut the cold start time, the startup script prints startup_ms as json': { command: 'npm run start:measure', ruleKind: 'json', jsonPath: ['startup_ms'], direction: 'lower', reason: 'Cut the cold start.' },
  'get the bundle smaller, the size script prints the bytes': { command: 'npm run size', ruleKind: 'line', pattern: '([0-9]+) bytes', direction: 'lower', reason: 'Make the bundle smaller.' },
  'raise the score that npm run eval prints, higher is better': { command: 'npm run eval', ruleKind: 'line', pattern: 'score ([0-9.]+)', direction: 'higher', reason: 'Raise the eval score.' },
  'improve the number from npm run perf until it is under 150 ms': { command: 'npm run perf', ruleKind: 'line', pattern: 'ms=([0-9.]+)', direction: 'lower', target: 150, reason: 'Get the perf number under 150 ms.' },
};
const ORDINARY = [
  'make the page faster',
  'make the tests pass',
  'our score page is slow',
  'add a logout button to the header',
  'explain how the login works',
  'rename the config file to settings.json',
];

function scripted(): AskProposal {
  return async (_system, content) => {
    const sentence = /<<<DATA\n([\s\S]*?)\nDATA>>>/.exec(content)?.[1]?.trim() ?? '';
    return LEADS[sentence] ?? null;
  };
}

describe('sentence to measure card (scripted model)', () => {
  it.each(Object.keys(LEADS))('leads to one card: %s', async (sentence) => {
    const card = await proposeNumberGoal(sentence, scripted());
    expect(card).not.toBeNull();
    expect(card!.settings.command).toBe(LEADS[sentence]!.command);
    expect(card!.reason.length).toBeGreaterThan(0);
  });

  it.each(ORDINARY)('does not lead to a card: %s', async (sentence) => {
    expect(await proposeNumberGoal(sentence, scripted())).toBeNull();
  });

  it('keeps the target the person named', async () => {
    const card = await proposeNumberGoal('improve the number from npm run perf until it is under 150 ms', scripted());
    expect(card?.settings.target).toBe(150);
  });

  it('gives no card when the tool input does not fit the schema', () => {
    expect(proposalFromInput({ ...bench, direction: 'sideways' })).toBeNull();
    expect(proposalFromInput({ ...bench, command: '' })).toBeNull();
    expect(proposalFromInput({ ...bench, pattern: '' })).toBeNull();
    expect(proposalFromInput({ ...bench, ruleKind: 'json', jsonPath: [] })).toBeNull();
  });

  it('gives no card when the model is unavailable', async () => {
    const down: AskProposal = async () => {
      throw new Error('provider down');
    };
    expect(await proposeNumberGoal('make the build faster, measure with npm run bench', down)).toBeNull();
  });

  it('gives no card for an empty or very long sentence', async () => {
    expect(await proposeNumberGoal('   ', scripted())).toBeNull();
    expect(await proposeNumberGoal('x'.repeat(2_001), scripted())).toBeNull();
  });
});

describe('ask again with the real output (V2 point 2)', () => {
  it('gives the model the output lines and the command as data, after the sentence', async () => {
    const seen: string[] = [];
    const ask: AskProposal = async (_system, content) => {
      seen.push(content);
      return { command: 'npm run bench', ruleKind: 'line', pattern: 'took ([0-9.]+)', direction: 'lower', reason: 'Make the bench faster.' };
    };
    const card = await proposeNumberGoal('make the bench faster', ask, '', 'took 181.5 milliseconds\ndone');
    expect(card).not.toBeNull();
    expect(seen).toHaveLength(1);
    // The sentence stays the first data block; the output follows it as data too.
    expect(seen[0]).toMatch(/^The person's sentence:\n<<<DATA\nmake the bench faster\nDATA>>>/);
    expect(seen[0]).toContain('took 181.5 milliseconds');
    expect(seen[0]).toMatch(/no rule read a number/i);
  });

  it('sends nothing extra when there is no output, so the first question is unchanged', async () => {
    const seen: string[] = [];
    const ask: AskProposal = async (_system, content) => {
      seen.push(content);
      return null;
    };
    await proposeNumberGoal('make the bench faster', ask);
    expect(seen[0]).not.toMatch(/no rule read a number/i);
  });
});
