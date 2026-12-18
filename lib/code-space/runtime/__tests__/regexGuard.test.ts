import { describe, expect, it } from 'vitest';
import { hasNestedQuantifier } from '../tools/readTools';

describe('hasNestedQuantifier', () => {
  it.each(['(a+)+$', '(.*)*x', '(\\w+\\s*)+end', '([a-z]*)+'])('flags %s', (pattern) => {
    expect(hasNestedQuantifier(pattern)).toBe(true);
  });
  it.each(['foo|bar', 'function\\s+\\w+', '(abc)+', '(a|b)*c', '\\(a+\\)+', 'export (default )?class'])('allows %s', (pattern) => {
    expect(hasNestedQuantifier(pattern)).toBe(false);
  });
});
