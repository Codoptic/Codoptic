import { describe, expect, it } from 'vitest';
import { buildJitSeed } from '../contextAssembler';
import { CodeAgentLoop } from '../codeAgentLoop';

// Shrinking the first message on overflow removes attached file bodies only. What the seed says after them (the
// Definition of Done and the validation commands) is the run's instructions and must stay.
function seedWithEvidence(): string {
  const evidence = buildJitSeed({
    task: 'fix the invoice totals',
    fileIndex: ['a.ts', 'b.ts'],
    mentionedSkeletons: ['--- FILE a.ts (full content) ---\nconst total = 1;\nexport default total;'],
  });
  return `${evidence}\n\nDefinition of Done for this implementation run:\n- The totals are right.\n\nValidation commands expected after changes:\n- npm test`;
}

describe('shrinking the seed evidence', () => {
  it('strips file bodies and keeps the instructions after them', () => {
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', seedWithEvidence());
    (loop as unknown as { stripSeedEvidence(): void }).stripSeedEvidence();
    const text = loop.messages[1]!.content;
    expect(text).not.toContain('const total = 1');
    expect(text).toContain('Definition of Done for this implementation run');
    expect(text).toContain('npm test');
  });

  it('skeletonizes file bodies and keeps the instructions after them', () => {
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', seedWithEvidence());
    (loop as unknown as { skeletonizeSeedEvidence(): void }).skeletonizeSeedEvidence();
    const text = loop.messages[1]!.content;
    expect(text).toContain('Definition of Done for this implementation run');
    expect(text).toContain('npm test');
  });
});
