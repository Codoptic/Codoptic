import { describe, expect, it } from 'vitest';
import { applyAcceptedDiffHunks, splitUnifiedDiffIntoHunks } from '@/components/code-space/diffHunks';
import { countChanges, unifiedDiff } from '../lineDiff';

/** Accepting every hunk must give the new file, and accepting none must leave the old one. */
function roundTrip(before: string, after: string) {
  const hunks = splitUnifiedDiffIntoHunks(unifiedDiff('a.js', before, after), before, after);
  expect(applyAcceptedDiffHunks(before, hunks, new Set(hunks.map((hunk) => hunk.id)))).toBe(after);
  expect(applyAcceptedDiffHunks(before, hunks, new Set())).toBe(before);
  return hunks;
}

describe('unifiedDiff', () => {
  it('shows a line added at the top without calling the rest changed', () => {
    const before = 'function quote() {\n  const base = 4;\n  return base;\n}\n';
    const after = "import { z } from './z.js';\n\nfunction quote() {\n  const base = 4;\n  return base * z;\n}\n";
    const diff = unifiedDiff('src/quote.js', before, after);
    expect(countChanges(diff)).toEqual({ additions: 3, deletions: 1 });
    expect(diff).toBe(
      "--- a/src/quote.js\n+++ b/src/quote.js\n@@ -1,4 +1,6 @@\n+import { z } from './z.js';\n+\n function quote() {\n   const base = 4;\n-  return base;\n+  return base * z;\n }\n",
    );
    roundTrip(before, after);
  });

  it('keeps the line under an insertion when that hunk is accepted', () => {
    roundTrip('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nd\nNEW\ne\nf\ng\nh\n');
  });

  it('makes separate hunks for distant changes, and either can be taken alone', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    const before = `${lines.join('\n')}\n`;
    const after = before.replace('line 3\n', 'three\n').replace('line 30\n', 'thirty\n');
    const hunks = roundTrip(before, after);
    expect(hunks.map((hunk) => hunk.header)).toEqual(['@@ -1,7 +1,7 @@', '@@ -28,7 +28,7 @@']);
    expect(applyAcceptedDiffHunks(before, hunks, new Set(['hunk:1']))).toBe(before.replace('line 30\n', 'thirty\n'));
  });

  it('keeps lines that look like a diff header', () => {
    roundTrip('-- drop me\nselect 1;\n', '++i;\nselect 1;\n');
  });

  it('handles new, emptied and newline-less files', () => {
    roundTrip('', 'a\nb\n');
    roundTrip('a\nb\n', '');
    roundTrip('a\nb', 'a\nc');
    roundTrip('a\nb', 'a\nb\n');
    expect(unifiedDiff('a', 'x\n', 'x\n')).toBe('');
  });

  it('is right for many random edits', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
    for (let round = 0; round < 300; round += 1) {
      const before = Array.from({ length: random(30) }, () => 'abcde'[random(5)]!);
      const after = [...before];
      for (let i = 0; i < random(8); i += 1) after.splice(random(after.length + 1), random(3), ...Array.from({ length: random(3) }, () => 'abcxyz'[random(6)]!));
      const text = (lines: string[]) => (lines.length ? `${lines.join('\n')}\n` : '');
      if (text(before) !== text(after)) roundTrip(text(before), text(after));
    }
  });

  it('stays quick when a large file is replaced', () => {
    const file = (tag: string) => Array.from({ length: 6_000 }, (_, i) => `${tag} ${i}`).join('\n');
    const started = Date.now();
    expect(countChanges(unifiedDiff('big', file('a'), file('b')))).toEqual({ additions: 6_000, deletions: 6_000 });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
