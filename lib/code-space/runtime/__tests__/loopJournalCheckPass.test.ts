import { describe, expect, it } from 'vitest';
import { emptyJournal, recordEntry, STAGES, type Evidence, type Journal } from '../loopJournal/journal';

// Round six W2.4: a journal pass cannot stand while the project's own check failed. Any other command is evidence only.

const NOW = Date.parse('2027-01-01T09:00:00Z');

/** Every stage before Revalidate, each with a summary that names evidence, so the pass is the only record in question. */
function roundBefore(evidence: Evidence[]): Journal {
  let journal = emptyJournal('s1', NOW);
  for (const stage of STAGES.slice(0, -1)) {
    const input = {
      stage,
      summary: `${stage} of src/parse.ts with 3 checks in \`npm run test\``,
      ...(stage === 'Evaluate' || stage === 'Audit' ? { findings: 0 } : {}),
    };
    const outcome = recordEntry(journal, input, () => evidence, 'run-1', NOW);
    if (!outcome.ok) throw new Error(`setup refused at ${stage}: ${outcome.reason}`);
    journal = outcome.value.journal;
  }
  return journal;
}

const pass = { stage: 'Revalidate', summary: 'Both checks were run again and agree: 0 open, src/parse.ts', acceptance: 'pass', open: 0 };

describe('a journal pass needs the project check', () => {
  it('refuses a pass while the project check ended with 1, even though another command exited 0', () => {
    const evidence: Evidence[] = [
      { command: 'node -e "console.log(1)"', exitCode: 0, at: NOW + 1 },
      { command: 'npm run test', exitCode: 1, at: NOW + 2 },
    ];
    const outcome = recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 3);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/npm run test.*nothing has passed/);
  });

  it('accepts the pass once the project check has run again and exited 0', () => {
    const evidence: Evidence[] = [
      { command: 'npm run test', exitCode: 1, at: NOW + 1 },
      { command: 'npm run test', exitCode: 0, at: NOW + 2 },
    ];
    expect(recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 3).ok).toBe(true);
  });

  it('keeps the old rule when no project check ran in the round', () => {
    const evidence: Evidence[] = [{ command: 'node -e "console.log(1)"', exitCode: 0, at: NOW + 1 }];
    expect(recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 3).ok).toBe(true);
  });

  it('counts the failing check even when later commands push it out of the last five', () => {
    const evidence: Evidence[] = [
      { command: 'npm run test', exitCode: 1, at: NOW + 1 },
      ...Array.from({ length: 6 }, (_, i) => ({ command: `node -e "${i}"`, exitCode: 0, at: NOW + 2 + i })),
    ];
    const outcome = recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 10);
    expect(outcome.ok).toBe(false);
  });

  it('accepts when a later whole-suite run passes after a narrower run failed', () => {
    const evidence: Evidence[] = [
      { command: 'npx vitest run a.test.ts', exitCode: 1, at: NOW + 1 },
      { command: 'npm test', exitCode: 0, at: NOW + 2 },
    ];
    expect(recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 3).ok).toBe(true);
  });

  it('does not accept a whole-suite pass that came before the failure', () => {
    const evidence: Evidence[] = [
      { command: 'npm test', exitCode: 0, at: NOW + 1 },
      { command: 'npm test', exitCode: 1, at: NOW + 2 },
    ];
    expect(recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 3).ok).toBe(false);
  });

  it('counts a failure the person asked to have passing, even when the pass names it as old', () => {
    const evidence: Evidence[] = [{ command: 'npm test', exitCode: 1, at: NOW + 1 }];
    const named = { ...pass, summary: 'npm test was already failing before the work' };
    expect(recordEntry(roundBefore(evidence), named, () => evidence, 'run-1', NOW + 3, { asksForPass: true }).ok).toBe(false);
  });

  it('excuses a failure named as old, lists it, and does not need the person to ask for passing tests', () => {
    const evidence: Evidence[] = [
      { command: 'npm run typecheck', exitCode: 0, at: NOW + 1 },
      { command: 'npm test', exitCode: 1, at: NOW + 2 },
    ];
    const named = { ...pass, summary: 'npm test was already failing before the work, so it is not mine' };
    const out = recordEntry(roundBefore(evidence), named, () => evidence, 'run-1', NOW + 3, { asksForPass: false });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.value.entry.excused).toEqual(['npm test']);
  });

  it('counts a failure with no sign of age, even when the summary says nothing about it', () => {
    const evidence: Evidence[] = [{ command: 'npm test', exitCode: 1, at: NOW + 1 }];
    expect(recordEntry(roundBefore(evidence), pass, () => evidence, 'run-1', NOW + 3, { failingBefore: [] }).ok).toBe(false);
  });
});
