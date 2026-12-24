import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { diagramHash } from '../layoutCache';

const hash = (text: string) => diagramHash(compile(text), { direction: 'DOWN' });

describe('the layout cache key', () => {
  const sequence = readFileSync(join(process.cwd(), 'examples', 'sequence.txt'), 'utf8');

  it('tells a sequence diagram from a flow with the same boxes and arrows', () => {
    expect(hash(sequence)).not.toBe(hash(sequence.replace('diagram: sequence\n', '')));
  });

  it('changes when a message in a sequence diagram changes', () => {
    expect(hash(sequence)).not.toBe(hash(sequence.replace('click Sign In', 'press Enter')));
  });
});
