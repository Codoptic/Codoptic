import { describe, expect, it } from 'vitest';
import { acceptanceLines, createImplementationContract, summarizeContract } from '../implementationContract';

const PLAN = [
  '## Summary',
  '- Not a requirement, just the summary.',
  '',
  '## Acceptance',
  '- The live feed shows new lines within a second.',
  '- [ ] Terminal output streams to the panel.',
  '1. The run log records each command.',
  '### Notes under acceptance',
  '- Not a requirement either.',
  '',
  '## Validation Plan',
  '- npm test',
].join('\n');

describe('implementation contract', () => {
  it('takes the requirements from the plan\'s Acceptance section, numbered R1, R2 in order', () => {
    const contract = createImplementationContract('Add a live feed', PLAN);
    expect(contract.requirements.map((item) => [item.id, item.text, item.source, item.status])).toEqual([
      ['R1', 'The live feed shows new lines within a second.', 'plan_acceptance', 'open'],
      ['R2', 'Terminal output streams to the panel.', 'plan_acceptance', 'open'],
      ['R3', 'The run log records each command.', 'plan_acceptance', 'open'],
    ]);
    expect(summarizeContract(contract)).toBe('0 of 3 requirement(s) met or not applicable. Ids: R1, R2, R3.');
  });

  it('takes no requirement from the request\'s bullets or punctuation: a run declares its own', () => {
    const contract = createImplementationContract('- Add live feed\n- Stream terminal output; fix the log.');
    expect(contract.requirements).toEqual([]);
    expect(summarizeContract(contract)).toMatch(/declare_work/);
  });

  it('keeps every line of a long Acceptance section, with no silent cap', () => {
    const lines = Array.from({ length: 60 }, (_, index) => `- Requirement number ${index + 1} holds.`);
    const contract = createImplementationContract('', ['## Acceptance', ...lines].join('\n'));
    expect(contract.requirements).toHaveLength(60);
    expect(contract.requirements.at(-1)?.id).toBe('R60');
  });

  it('reads a checkbox, a bullet or a numbered line, and stops at the next heading of any level', () => {
    expect(acceptanceLines('## Acceptance\n- a\n- [x] b\n2) c\n## Next\n- d')).toEqual(['a', 'b', 'c']);
    expect(acceptanceLines('## Summary\n- a')).toEqual([]);
  });
});
