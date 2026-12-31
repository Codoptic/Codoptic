import { describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn } from '@/lib/agent/providers';
import { testsAllSkipped } from '../checkCommands';
import { addMissingDemands, countsFailure, demandSentences, doubtfulFinish, failSentences, failureSignature, quoteIsInRequest } from '../goalFinish';
import { askedForPassingTests, reasonSaysStillFails } from '../goalJudge';
import { NOT_DEMANDS, ORDINARY_REQUESTS, PASSING_ASKS, REASONS_WITHOUT_A_COUNT, REASONS_WITH_A_COUNT, REQUESTS_WITH_EXTRA_SENTENCES } from './goalFinishCases';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn(), chatTurnWithToolsStream: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const answer = (name: string, input: Record<string, unknown>) => mocked.mockResolvedValue({ text: '', stopReason: 'tool_use', toolCalls: [{ id: 't', name, input }] } as AssistantTurn);
const session = { id: 'openai', model: 'test', apiKey: '' } as never;

describe('a test run that showed no test passing', () => {
  it.each([
    ['vitest, every test skipped', ' Test Files  1 skipped (1)\n      Tests  3 skipped (3)'],
    ['jest, every test skipped', 'Tests:       3 skipped, 3 total'],
    ['pytest, every test skipped', '=== 3 skipped in 0.02s ==='],
    ['node TAP, every test skipped', '# tests 3\n# pass 0\n# skipped 3'],
  ])('counts as showing nothing: %s', (_name, output) => {
    expect(testsAllSkipped(output)).toBe(true);
  });

  it.each([
    ['vitest, some passed', 'Tests  2 passed | 1 skipped (3)'],
    ['jest, some passed', 'Tests:       1 skipped, 2 passed, 3 total'],
    ['pytest, some passed', '=== 2 passed, 3 skipped in 0.1s ==='],
    ['node TAP, some passed', '# pass 2\n# skipped 1'],
    ['all passed, none skipped', 'Tests  3 passed (3)'],
    ['skipped and failed', 'Tests:       3 skipped, 1 failed, 3 total'],
    ['no output', ''],
  ])('does not count as showing nothing: %s', (_name, output) => {
    expect(testsAllSkipped(output)).toBe(false);
  });
});

describe('asking whether the person wants passing tests', () => {
  it('reads the quote only when it is in the request word for word', () => {
    expect(quoteIsInRequest('Make the tests pass', 'Please make the tests pass before you finish.')).toBe(true);
    expect(quoteIsInRequest('MAKE THE TESTS PASS', 'Please make the tests pass.')).toBe(true);
    expect(quoteIsInRequest('make the suite pass', 'Please make the tests pass.')).toBe(false);
    expect(quoteIsInRequest('', 'Please make the tests pass.')).toBe(false);
  });

  it('is yes when the model quotes its words from the request', async () => {
    answer('passing_tests_asked', { asks: true, quote: 'Get the test suite green.' });
    expect(await askedForPassingTests(session, { request: 'Get the test suite green.' })).toEqual({ asks: true, quote: 'Get the test suite green.', answered: true });
  });

  it('is no when the quote is not in the request, however sure the model is', async () => {
    answer('passing_tests_asked', { asks: true, quote: 'make the suite pass' });
    expect(await askedForPassingTests(session, { request: 'Get the test suite green.' })).toEqual({ asks: false, quote: null, answered: true });
  });

  it('is no, and not kept, when no model answers', async () => {
    mocked.mockResolvedValue({ text: 'no idea', stopReason: 'end_turn', toolCalls: [] } as AssistantTurn);
    expect(await askedForPassingTests(session, { request: 'Get the test suite green.' })).toEqual({ asks: false, quote: null, answered: false });
  });

  it.each(PASSING_ASKS)('the words of the request are quoted for: $request', ({ request, quote }) => {
    if (quote) expect(quoteIsInRequest(quote, request)).toBe(true);
    else expect(quoteIsInRequest(request, request)).toBe(true); // nothing to quote, so no quote is needed
  });
});

describe('a finish reason that says a failure', () => {
  it.each(REASONS_WITH_A_COUNT)('is settled by the count in code: %s', (reason) => {
    expect(countsFailure(reason)).toBe(true);
  });

  it.each(REASONS_WITHOUT_A_COUNT)('is not settled by a count, so no count sends it back: %s', (reason) => {
    expect(countsFailure(reason)).toBe(false);
  });

  it('asks the model about each sentence with a fail word, and sends back only on a yes', async () => {
    const asked: string[] = [];
    const sent = await doubtfulFinish({ reason: 'The fallback for invalid input fails safely. The login test still fails.', shows: [], failed: [], askedForTests: false, quote: null, askFails: async (sentence) => (asked.push(sentence), sentence.includes('login')) });
    expect(asked).toEqual(['The fallback for invalid input fails safely.', 'The login test still fails.']);
    expect(sent?.sendBack).toContain('"The login test still fails."');
  });

  it.each(REASONS_WITHOUT_A_COUNT)('sends back nothing when the model says no: %s', async (reason) => {
    const sent = await doubtfulFinish({ reason, shows: [], failed: [], askedForTests: false, quote: null, askFails: async () => false });
    expect(sent).toBeNull();
  });

  it('sends back a certain count without asking the model', async () => {
    const askFails = vi.fn(async () => false);
    const sent = await doubtfulFinish({ reason: '0 passed, 3 failed.', shows: [], failed: ['npm run test'], askedForTests: false, quote: null, askFails });
    expect(askFails).not.toHaveBeenCalled();
    expect(sent?.sendBack).toContain('"0 passed, 3 failed."');
    expect(sent?.sendBack).toContain('`npm run test`');
  });

  it('finds the fail sentences that a model would be asked about', () => {
    expect(failSentences('Done. The login test fails. Lint is clean.')).toEqual(['The login test fails.']);
  });

  it('quotes the person and names the check when their tests showed nothing, and sends back once', async () => {
    const sent = await doubtfulFinish({ reason: 'All done.', shows: ['npm run test'], failed: [], askedForTests: true, quote: 'Make the tests pass.', askFails: async () => false });
    expect(sent?.sendBack).toContain('You asked: "Make the tests pass."');
    expect(sent?.sendBack).toContain('`npm run test`');
  });

  it('is not raised for a project whose tests show nothing when the person did not ask for them', async () => {
    expect(await doubtfulFinish({ reason: 'All done.', shows: ['npm run test'], failed: [], askedForTests: false, quote: null, askFails: async () => false })).toBeNull();
  });

  it('asks the model about one reason sentence and reads only a yes', async () => {
    answer('still_fails', { yes: true });
    expect(await reasonSaysStillFails(session, { sentence: 'The login test still fails.', request: 'Fix login.' })).toBe(true);
    answer('still_fails', { yes: false });
    expect(await reasonSaysStillFails(session, { sentence: 'The test for failed logins passes.', request: 'Fix login.' })).toBe(false);
  });
});

describe('demands the checklist leaves out', () => {
  it('asks nothing for a request of one sentence', () => {
    expect(demandSentences('Rename the variable count to total in utils.ts.')).toEqual([]);
  });

  it('skips questions, greetings and code in code, and keeps the rest to ask', () => {
    expect(demandSentences(NOT_DEMANDS.join(' '))).toEqual([]);
    const kept = demandSentences('Add a dark mode toggle to the settings page. Is it fast enough? I am on Node 24.');
    expect(kept).toEqual(['Add a dark mode toggle to the settings page.', 'I am on Node 24.']);
  });

  it('adds a demand only on two clear yeses, in the person\'s own words', async () => {
    const request = 'Add a parser. Document it. Surprise me with the colours.';
    const added = await addMissingDemands(['The parser is added'], request, async (sentence) => (sentence === 'Document it.' ? { mustHold: true, missing: true } : { mustHold: true, missing: false }));
    expect(added).toEqual(['The parser is added', 'Document it.']);
  });

  it('adds nothing on a doubt or with no answer', async () => {
    const request = 'Add a parser. Document it. Keep the exports the same.';
    expect(await addMissingDemands(['The parser is added'], request, async () => ({ mustHold: true, missing: false }))).toEqual(['The parser is added']);
    expect(await addMissingDemands(['The parser is added'], request, async () => { throw new Error('no answer'); })).toEqual(['The parser is added']);
  });

  it('asks each sentence once, together, and adds no more than the cap', async () => {
    const sentences = Array.from({ length: 10 }, (_, index) => `Make thing number ${index} work properly.`);
    const ask = vi.fn(async () => ({ mustHold: true, missing: true }));
    const added = await addMissingDemands([], sentences.join(' '), ask);
    expect(ask).toHaveBeenCalledTimes(10);
    expect(added).toHaveLength(6);
  });

  it.each(ORDINARY_REQUESTS)('asks one question per sentence of an ordinary request: %s', async (request) => {
    const ask = vi.fn(async () => ({ mustHold: false, missing: false }));
    await addMissingDemands(['A list'], request, ask);
    expect(ask).toHaveBeenCalledTimes(demandSentences(request).length);
  });

  it('asks about every sentence of the request that was pasted into the list', () => {
    // The thank-you is skipped in code; the other seven are asked about.
    expect(demandSentences(REQUESTS_WITH_EXTRA_SENTENCES[0]!)).toHaveLength(7);
  });
});

describe('a failure that repeats', () => {
  it('is the same only when the reason and the failing checks are the same', () => {
    expect(failureSignature(['npm run test'], 'R1 not shown: tests fail.')).toBe(failureSignature(['npm run test'], 'R1 not shown: tests fail.'));
  });

  it('is progress when a count went down, so it is not a repeat', () => {
    expect(failureSignature(['npm run test'], '2 tests fail.')).not.toBe(failureSignature(['npm run test'], '1 test fails.'));
  });

  it('differs when the failing check differs', () => {
    expect(failureSignature(['npm run test'], 'tests fail')).not.toBe(failureSignature(['npm run lint'], 'tests fail'));
  });
});
