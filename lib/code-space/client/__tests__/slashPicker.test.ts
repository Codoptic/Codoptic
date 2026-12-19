import { describe, expect, it } from 'vitest';
import { filterCommands, slashQuery } from '../slashPicker';
import type { SlashCommand } from '../commandRequests';

function command(name: string, description = `Runs ${name}`): SlashCommand {
  return { name, description, origin: 'user' };
}

describe('slashQuery', () => {
  it('returns the empty query for a lone slash', () => {
    expect(slashQuery('/')).toBe('');
  });

  it('returns the text after the leading slash while there is no space yet', () => {
    expect(slashQuery('/rev')).toBe('rev');
    expect(slashQuery('/review-pr')).toBe('review-pr');
  });

  it('returns null once a space ends the command name', () => {
    expect(slashQuery('/review ')).toBeNull();
    expect(slashQuery('/review main branch')).toBeNull();
  });

  it('returns null when the prompt does not start with a slash', () => {
    expect(slashQuery('')).toBeNull();
    expect(slashQuery('review')).toBeNull();
    expect(slashQuery(' /review')).toBeNull();
  });

  it('returns null for a multi-line prompt', () => {
    expect(slashQuery('/rev\n')).toBeNull();
    expect(slashQuery('/rev\nmore text')).toBeNull();
    expect(slashQuery('/rev\r\n')).toBeNull();
  });
});

describe('filterCommands', () => {
  const commands = [command('deploy'), command('review'), command('preview'), command('ReVise-docs')];

  it('lists prefix matches before substring matches', () => {
    const names = filterCommands(commands, 'pre').map((item) => item.name);
    expect(names).toEqual(['preview']);

    const ordered = filterCommands([command('my-review'), command('review-pr'), command('reviewer')], 'review').map((item) => item.name);
    expect(ordered).toEqual(['review-pr', 'reviewer', 'my-review']);
  });

  it('matches case-insensitively', () => {
    expect(filterCommands(commands, 'REV').map((item) => item.name)).toEqual(['review', 'ReVise-docs', 'preview']);
  });

  it('matches on the name, not the description', () => {
    const described = [command('alpha', 'Writes a changelog')];
    expect(filterCommands(described, 'changelog')).toEqual([]);
  });

  it('returns every command for an empty query, capped at eight', () => {
    const many = Array.from({ length: 12 }, (_, index) => command(`cmd-${index}`));
    const result = filterCommands(many, '');
    expect(result).toHaveLength(8);
    expect(result[0]?.name).toBe('cmd-0');
  });

  it('caps the result at eight even when more match', () => {
    const many = Array.from({ length: 20 }, (_, index) => command(`fix-${index}`));
    expect(filterCommands(many, 'fix')).toHaveLength(8);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterCommands(commands, 'zzz')).toEqual([]);
  });
});
