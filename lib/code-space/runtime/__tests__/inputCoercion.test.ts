import { describe, expect, it } from 'vitest';
import { coerceToolInput, rebasePath, rebaseToolPaths } from '../inputCoercion';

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

describe('rebaseToolPaths', () => {
  const root = '/Users/me/proj';
  it('strips the project root and invented sandbox roots', () => {
    expect(rebasePath('/Users/me/proj/src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/Users/me/proj', root)).toBe('.');
    expect(rebasePath('/workspace/src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/workspace', root)).toBe('.');
    expect(rebasePath('/testbed/pkg/x.py', root)).toBe('pkg/x.py');
  });
  it('leaves relative paths and unrelated absolute paths alone', () => {
    expect(rebasePath('src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/etc/passwd', root)).toBe('/etc/passwd');
    expect(rebasePath('/Users/me/proj2/a.ts', root)).toBe('/Users/me/proj2/a.ts');
  });
  it('rewrites paths nested in edits and files, and only under path-like keys', () => {
    const out = rebaseToolPaths({ edits: [{ path: '/workspace/a.ts', search: '/workspace/keep', replace: 'x' }], cwd: '/workspace/sub' }, root);
    expect(out).toEqual({ edits: [{ path: 'a.ts', search: '/workspace/keep', replace: 'x' }], cwd: 'sub' });
  });
  it('returns the same object when nothing changes', () => {
    const input = { path: 'src/a.ts' };
    expect(rebaseToolPaths(input, root)).toBe(input);
  });
});
