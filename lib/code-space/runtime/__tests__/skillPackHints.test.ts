import { describe, expect, it } from 'vitest';
import { formatSkillCatalog, matchSkills, skillHint, type SkillCatalogEntry } from '../skills';
import type { DiskSkill } from '../skillFormat';

// Audit F8: a small pack was never named, and a request that is a skill's own description got no hint.
function pack(name: string, count: number, description: string): DiskSkill[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${name}:skill-${index}`,
    origin: 'user' as const,
    description: index === 0 ? description : `Helps with topic ${index} for this team.`,
    body: 'Body.',
    path: `${name}/skill-${index}/SKILL.md`,
  }));
}

const asEntries = (skills: DiskSkill[]): SkillCatalogEntry[] => skills.map((skill) => ({ id: skill.id, title: skill.id, description: skill.description, origin: 'user' }));

describe('skills reach the model (audit F8)', () => {
  it('lists every skill of a five-skill pack by name in the index', () => {
    const text = formatSkillCatalog(asEntries(pack('acme', 5, 'Check this release before it ships to production.')));
    expect(text).toContain('- acme:skill-0: Check this release before it ships to production.');
    expect(text).toContain('- acme:skill-4:');
    expect(text).not.toContain('acme (5)');
  });

  it('keeps a count for a large pack', () => {
    const text = formatSkillCatalog(asEntries(pack('big', 40, 'Writes a report.')));
    expect(text).toContain('big (40)');
    expect(text).not.toContain('- big:skill-0');
  });

  it('offers a skill whose own description fits the request, in a pack of five', () => {
    const skills = pack('acme', 5, 'Check this release before it ships to production.');
    expect(skillHint('Check this release before it ships to production', skills)).toContain('acme:skill-0');
  });

  it('offers at most five close skills', () => {
    const skills = pack('acme', 12, 'Check release notes and ship the release to production.');
    expect(matchSkills('Check release notes and ship the release to production', skills, 5, true).length).toBeLessThanOrEqual(5);
  });

  it('says nothing for a request none of the skills is about', () => {
    expect(skillHint('Bake a sourdough loaf', pack('acme', 5, 'Check this release before it ships to production.'))).toBe('');
  });
});
