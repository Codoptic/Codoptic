import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeSpec } from '../re-bench';

const block = (n: number, lang = 'js', indent = '') => [`${indent}\`\`\`${lang}`, ...Array.from({ length: n }, (_, i) => `${indent}line ${i}`), `${indent}\`\`\``];

describe('sanitizeSpec', () => {
  it('removes only code blocks longer than 12 lines, and keeps the prose around them', () => {
    const spec = ['# Spec', ...block(20), 'prose kept', ...block(3), 'more prose'].join('\n');
    const { text, removedBlocks } = sanitizeSpec(spec);
    expect(removedBlocks).toBe(1);
    expect(text).toContain('prose kept');
    expect(text).toContain('line 2');
    expect(text).toContain('more prose');
    expect(text).not.toContain('line 19');
  });

  it('is not thrown off by triple backticks inside an inline code span', () => {
    const spec = [
      '2. Strip fences: `reply.replace(/```[\\s\\S]*?```/g, " ")`',
      ...block(3, 'js', '  '),
      'The contradictions algorithm: quote each one exactly, parse JSON with extractJson.',
      ...block(3, 'js', '  '),
      ...block(30, 'bash'),
      'tail prose',
    ].join('\n');
    const { text, removedBlocks } = sanitizeSpec(spec);
    expect(removedBlocks).toBe(1);
    expect(text).toContain('The contradictions algorithm');
    expect(text).toContain('tail prose');
  });

  it('keeps the writer-guard spec that round 4 cut, when it is on this machine', () => {
    const file = path.join(os.homedir(), 'Downloads/codoptic-agent-bench/re/r4/codoptic/writer-guard/A/SPEC.md');
    if (!existsSync(file)) return;
    const { text } = sanitizeSpec(readFileSync(file, 'utf8'));
    expect(text).toContain('Quote each one exactly as written in the reply');
  });
});
