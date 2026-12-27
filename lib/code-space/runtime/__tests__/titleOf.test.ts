import { expect, it } from 'vitest';
import { titleOf } from '../runIndex';

it('a title says what was asked, not which skills were named first', () => {
  expect(titleOf('/liam-skills:device-cleanup Help me clean this Mac')).toBe('Help me clean this Mac');
  expect(titleOf('/plan /pack:one-skill Fix the parser')).toBe('Fix the parser');
  expect(titleOf('/liam-skills:device-cleanup')).toBe('device-cleanup');
});

it('a path, or a command later in the sentence, stays', () => {
  expect(titleOf('/Users/me/app does not start')).toBe('/Users/me/app does not start');
  expect(titleOf('Fix it, then run /review')).toBe('Fix it, then run /review');
});
