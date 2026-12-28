import { describe, expect, it } from 'vitest';
import { jsonSchemaProblem, parseResultJson } from '../jsonSchema';

describe('JSON schema for a headless result', () => {
  it('reads JSON from the answer, including a fenced block', () => {
    expect(parseResultJson('{"ok":true}')).toEqual({ ok: true });
    expect(parseResultJson('Here:\n```json\n{"ok":false}\n```')).toEqual({ ok: false });
    expect(parseResultJson('not json')).toBeUndefined();
  });

  it('names the first way a value misses the schema', () => {
    const schema = { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } }, additionalProperties: false };
    expect(jsonSchemaProblem({ ok: true }, schema)).toBeNull();
    expect(jsonSchemaProblem({ ok: 'yes' }, schema)).toMatch(/ok/);
    expect(jsonSchemaProblem({}, schema)).toMatch(/ok/);
    expect(jsonSchemaProblem({ ok: true, extra: 1 }, schema)).toMatch(/extra/);
  });
});
