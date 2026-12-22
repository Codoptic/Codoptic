import { describe, expect, it } from 'vitest';
import { closePartialJson } from '../partialJson';

describe('closePartialJson', () => {
  it('reads a create_files call cut off inside the content, and names the cut key', () => {
    const raw = '{"files":[{"path":"a.md","content":"whole","reason":"x"},{"path":"SPEC.md","content":"# Spec\\nline one\\nline tw';
    const closed = closePartialJson(raw)!;
    expect(closed.cutKey).toBe('content');
    expect(closed.value).toEqual({ files: [{ path: 'a.md', content: 'whole', reason: 'x' }, { path: 'SPEC.md', content: '# Spec\nline one\nline tw' }] });
  });

  it('drops a half-written escape', () => {
    expect(closePartialJson('{"content":"a\\')!.value).toEqual({ content: 'a' });
    expect(closePartialJson('{"content":"a\\u00')!.value).toEqual({ content: 'a' });
    expect(closePartialJson('{"content":"a\\"b')!.value).toEqual({ content: 'a"b' });
  });

  it('closes a cut that is not inside a value string, with no cut key', () => {
    expect(closePartialJson('{"files":[{"path":"a.md","content":"x"},')).toEqual({ value: { files: [{ path: 'a.md', content: 'x' }] }, cutKey: null });
    expect(closePartialJson('{"files":[{"path":"a.md","reason"')!.value).toEqual({ files: [{ path: 'a.md', reason: null }] });
    expect(closePartialJson('{"files":[{"path":"a.md","reason": ')!.value).toEqual({ files: [{ path: 'a.md', reason: null }] });
    expect(closePartialJson('{"files":[{"pa')!.value).toEqual({ files: [{ pa: null }] });
  });

  it('names the key of a cut string after other keys, and keeps braces inside strings as text', () => {
    const closed = closePartialJson('{"path":"x.ts","content":"if (a) { return [1, 2]; }\\nconst s = \\"}\\";\\n')!;
    expect(closed.cutKey).toBe('content');
    expect(closed.value).toEqual({ path: 'x.ts', content: 'if (a) { return [1, 2]; }\nconst s = "}";\n' });
  });

  it('returns whole JSON unchanged, and null for text it cannot close', () => {
    expect(closePartialJson('{"a":[1,2]}')).toEqual({ value: { a: [1, 2] }, cutKey: null });
    expect(closePartialJson('{"a":tru')).toBeNull();
  });
});
