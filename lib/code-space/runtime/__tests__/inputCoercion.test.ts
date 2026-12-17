import { describe, expect, it } from 'vitest';
import { coerceToolInput } from '../inputCoercion';

const schema = { properties: { edits: { type: 'array' }, path: { type: 'string' }, startLine: { type: 'number' }, force: { type: 'boolean' }, opts: { type: 'object' } } };

describe('coerceToolInput', () => {
  it('parses a JSON-encoded array argument', () => {
    const out = coerceToolInput({ edits: '[{"path":"a.ts","search":"x","replace":"y","reason":"r"}]' }, schema);
    expect(out.edits).toEqual([{ path: 'a.ts', search: 'x', replace: 'y', reason: 'r' }]);
  });

  it('parses numbers, booleans and objects given as strings', () => {
    expect(coerceToolInput({ startLine: '12', force: 'true', opts: '{"a":1}' }, schema)).toEqual({ startLine: 12, force: true, opts: { a: 1 } });
  });

  it('never touches string-typed fields, even when they look like JSON', () => {
    const input = { path: '[1,2]' };
    expect(coerceToolInput(input, schema)).toBe(input);
  });

  it('leaves invalid or wrong-shaped JSON alone for the tool to report', () => {
    expect(coerceToolInput({ edits: '[{broken' }, schema).edits).toBe('[{broken');
    expect(coerceToolInput({ edits: '{"a":1}' }, schema).edits).toBe('{"a":1}');
  });

  it('returns the same object when nothing changes', () => {
    const input = { edits: [{ path: 'a' }] };
    expect(coerceToolInput(input, schema)).toBe(input);
  });
});
