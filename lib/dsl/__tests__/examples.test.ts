import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from '../parser';

const dir = join(__dirname, '../../../examples');
const samples = readdirSync(dir).filter((name) => name.endsWith('.txt'));

describe('the shipped example diagrams', () => {
  it('has samples to check', () => {
    expect(samples.length).toBeGreaterThan(0);
  });

  it.each(samples)('%s parses without errors', (name) => {
    const { diagnostics } = parse(readFileSync(join(dir, name), 'utf8'));
    const errors = diagnostics.filter((d) => d.severity === 'error');
    expect(errors.map((d) => `${d.line}:${d.column} ${d.message}`)).toEqual([]);
  });
});
