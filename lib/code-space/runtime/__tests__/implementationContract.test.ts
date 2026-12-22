import { describe, expect, it } from 'vitest';
import { createImplementationContract, summarizeContract } from '../implementationContract';

describe('implementation contract', () => {
  it('takes the checklist lines of the request and plan as acceptance criteria', () => {
    const contract = createImplementationContract('', '- Add live feed\n- Stream terminal output');
    expect(contract.requirements.map((requirement) => requirement.text)).toEqual(['Add live feed', 'Stream terminal output']);
    expect(summarizeContract(contract)).toMatch(/^2 requirement\(s\) from the request and plan, given to the independent reviewer/);
  });

  it('falls back to the request itself when it has no checklist', () => {
    const contract = createImplementationContract('Update answer in src.ts');
    expect(contract.requirements.map((requirement) => requirement.text)).toEqual(['Update answer in src.ts']);
  });
});
