import { describe, expect, it } from 'vitest';
import { pointsIn } from '../tester';

const point = (requirement: string) => ({ asked: 'as asked', requirement, example: 'one input', expected: 'one result', about: 'what the code does' });

describe('which listed points are probed', () => {
  it('leaves the project\'s own test command to the run\'s checks', () => {
    const kept = pointsIn({ points: ['npm test exits successfully.', 'The test suite must pass when run with pnpm run test', 'pytest passes', 'removeStock refuses to go below zero.', 'runner.start() starts npm test in the folder it is given.', 'password(text) passes only strong words.'].map(point) });
    expect(kept?.map((row) => row.requirement)).toEqual(['removeStock refuses to go below zero.', 'runner.start() starts npm test in the folder it is given.', 'password(text) passes only strong words.']);
  });
});
