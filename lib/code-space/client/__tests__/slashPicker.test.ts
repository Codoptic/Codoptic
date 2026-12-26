import { describe, expect, it } from 'vitest';
import { filterCommands, MAX_PICKER_OPTIONS, slashToken } from '../slashPicker';
import type { SlashCommand } from '../commandRequests';

function command(name: string, description = `Runs ${name}`): SlashCommand {
  return { name, description, origin: 'user' };
}

describe('slashToken', () => {
  it('reads the name being typed at the start, after a command, and later in the text', () => {
    expect(slashToken('/')).toEqual({ query: '', leading: true });
    expect(slashToken('/rev')).toEqual({ query: 'rev', leading: true });
    expect(slashToken('/goal /')).toEqual({ query: '', leading: true });
    expect(slashToken('Fix this\nthen /qa')).toEqual({ query: 'qa', leading: false });
  });

  it('leaves settled names, paths, fractions and plain text alone', () => {
    for (const text of ['', 'review', '/review ', 'see src/app', '/etc/hosts', 'about 1/', 'https://']) expect(slashToken(text)).toBeNull();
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

  it('returns every command for an empty query, up to the cap', () => {
    const many = Array.from({ length: MAX_PICKER_OPTIONS + 20 }, (_, index) => command(`cmd-${index}`));
    const result = filterCommands(many, '');
    expect(result).toHaveLength(MAX_PICKER_OPTIONS);
    expect(result[0]?.name).toBe('cmd-0');
  });

  it('offers only names that start with the query inside a sentence', () => {
    expect(filterCommands(commands, 'rev', false).map((item) => item.name)).toEqual(['review', 'ReVise-docs']);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterCommands(commands, 'zzz')).toEqual([]);
  });
});
