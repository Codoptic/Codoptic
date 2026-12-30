import { describe, expect, it } from 'vitest';
import { parseBestCommand } from '../bestCommand';

describe('/best in the composer', () => {
  it('starts three tries for the task when no number is given', () => {
    expect(parseBestCommand('/best fix the login bug')).toEqual({ tries: 3, task: 'fix the login bug' });
  });

  it('takes an optional number of tries from 2 to 4 before the task', () => {
    expect(parseBestCommand('/best 2 fix it')).toEqual({ tries: 2, task: 'fix it' });
    expect(parseBestCommand('/best 4 fix the login bug')).toEqual({ tries: 4, task: 'fix the login bug' });
  });

  it('says so when the number is out of range or the task is missing', () => {
    expect(parseBestCommand('/best 5 x')).toEqual({ error: 'Choose 2 to 4 tries.' });
    expect(parseBestCommand('/best 1 x')).toEqual({ error: 'Choose 2 to 4 tries.' });
    expect(parseBestCommand('/best')).toEqual({ error: 'Say what the task is after /best.' });
    expect(parseBestCommand('/best 3')).toEqual({ error: 'Say what the task is after /best.' });
  });

  it('is not the command for other text', () => {
    expect(parseBestCommand('hello /best')).toBeNull();
    expect(parseBestCommand('/bestow x')).toBeNull();
    expect(parseBestCommand('/review')).toBeNull();
  });
});
