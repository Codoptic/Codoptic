/** Asking about jobs from any chat: what is running, how far, and stop one by its name. These never reach the model. */
import { describe, expect, it } from 'vitest';
import { jobWords } from '../jobWords';

describe('jobWords', () => {
  it.each([
    ['What are you working on?', { kind: 'list' }],
    ['what are you doing', { kind: 'list' }],
    ['how far is it?', { kind: 'progress' }],
    ['How far along is it', { kind: 'progress' }],
    ['how is the research going?', { kind: 'progress' }],
    ['stop the research one', { kind: 'stop', name: 'research', word: 'one' }],
    ['cancel the battery job.', { kind: 'stop', name: 'battery', word: 'job' }],
  ])('reads %j', (text, expected) => {
    expect(jobWords(text)).toEqual(expected);
  });

  it.each(['stop the shop', "Don't stop", 'stop by the shop', 'cancel my 3pm', 'stop the research', 'what time is it'])(
    'leaves %j for the model',
    (text) => {
      expect(jobWords(text)).toBeNull();
    },
  );
});
