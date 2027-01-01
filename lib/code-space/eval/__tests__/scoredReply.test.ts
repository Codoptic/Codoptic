import { describe, expect, it } from 'vitest';
import { scoredReply } from '../runAttempt';

// V1-E7 point 1: a run whose change was right ended "Not verified: Still open at completion" and was scored as a fail.
describe('scoredReply', () => {
  it('takes the verification lead off a reply whose change was right', () => {
    const closing = 'Not verified: Still open at completion: R1: greet.js says Hi.\n\nThe greeting in greet.js now says Hello.';
    expect(scoredReply(closing)).toEqual({ reply: 'The greeting in greet.js now says Hello.', failedCheck: null });
  });

  it('keeps an independent-check lead out of the scored reply too', () => {
    const closing = 'Not verified: The independent check could not settle, so the request is not confirmed: not settled: x.\n\n- Tuesday 10am\n- Room 4';
    expect(scoredReply(closing).reply).toBe('- Tuesday 10am\n- Room 4');
    expect(scoredReply(closing).failedCheck).toBeNull();
  });

  it('counts a run whose own check command failed as a failure', () => {
    const closing = 'Not verified: `npm test` failed.\n\nThe greeting now says Hello.';
    expect(scoredReply(closing).failedCheck).toBe('Not verified: `npm test` failed.');
  });

  it('leaves a reply with no lead as it is', () => {
    expect(scoredReply('- Tuesday 10am')).toEqual({ reply: '- Tuesday 10am', failedCheck: null });
  });
});
