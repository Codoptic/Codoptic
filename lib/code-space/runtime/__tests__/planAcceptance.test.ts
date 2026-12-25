import { describe, expect, it } from 'vitest';
import { planContainsRequiredSections, REQUIRED_PLAN_SECTIONS } from '../planningEngine';
import { acceptanceLines } from '../implementationContract';

const sections = (extra: string[] = []) => REQUIRED_PLAN_SECTIONS.filter((title) => !extra.includes(title)).map((title) => `## ${title}\n- item`).join('\n\n');

describe('plan Acceptance section', () => {
  it('is a required section, so a plan without it is sent back', () => {
    expect(REQUIRED_PLAN_SECTIONS).toContain('Acceptance');
    expect(planContainsRequiredSections(sections(['Acceptance']))).toBe(false);
    expect(planContainsRequiredSections(sections())).toBe(true);
  });

  it('gives the ledger one requirement per checkable line', () => {
    const plan = '## Acceptance\n- src/parser.ts contains the empty-input branch.\n- `npm test` exits 0 after the last edit.';
    expect(acceptanceLines(plan)).toEqual(['src/parser.ts contains the empty-input branch.', '`npm test` exits 0 after the last edit.']);
  });
});
