import { describe, expect, it } from 'vitest';
import { parseSkillDocument } from '../skillFormat';

function doc(lines: string[]): string {
  return ['---', ...lines, '---', 'Body text.'].join('\n');
}

describe('allowed-tools in a skill file (audit F9)', () => {
  it('reads a YAML block list as the tools the skill names', () => {
    const parsed = parseSkillDocument(doc(['name: release', 'description: Check a release.', 'allowed-tools:', '  - Read', '  - "Bash(git status)"']));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.wants).toEqual(['allowed-tools: Read, Bash(git status)']);
  });

  it('reads the one-line string form the same way', () => {
    const parsed = parseSkillDocument(doc(['name: release', 'description: Check a release.', 'allowed-tools: Read, Bash(git:*)']));
    expect(parsed.ok && parsed.wants).toEqual(['allowed-tools: Read, Bash(git:*)']);
  });

  it('still ignores a flow collection, as before', () => {
    const parsed = parseSkillDocument(doc(['name: release', 'description: Check a release.', 'allowed-tools: [run_command]']));
    expect(parsed.ok && parsed.ignoredKeys).toContain('allowed-tools');
  });
});
