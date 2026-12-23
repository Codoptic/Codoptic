import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { applyDriftUpdates, REMOVED_NOTE } from '@/lib/diagram-drift/applyDrift';

describe('applyDriftUpdates', () => {
  it('rewrites a moved source and a changed line, and leaves the rest of the text alone', () => {
    const dsl = 'Session [color: blue, source: "src/session.ts:2"]\nAuth [note: "keep"]\nSession -> Auth: calls';
    const next = applyDriftUpdates(dsl, [{ nodeName: 'Session', kind: 'set-source', source: 'src/auth/session.ts:4' }]);
    const session = compile(next).nodes.find((n) => n.name === 'Session');
    expect(session?.source).toBe('src/auth/session.ts:4');
    expect(session?.color).toBe('blue');
    expect(next).toContain('Session -> Auth: calls');
  });

  it('marks a removed source: the source goes and the note says why, keeping an earlier note', () => {
    const dsl = 'Old [source: "src/gone.ts:1", note: "reads orders"]';
    const next = applyDriftUpdates(dsl, [{ nodeName: 'Old', kind: 'mark-removed', was: 'src/gone.ts:1' }]);
    const node = compile(next).nodes.find((n) => n.name === 'Old');
    expect(node?.source ?? null).toBeNull();
    expect(node?.note).toBe(`reads orders ${REMOVED_NOTE}`);
  });

  it('does not repeat the removed marker when applied twice', () => {
    const dsl = 'Old [source: "src/gone.ts:1"]';
    const once = applyDriftUpdates(dsl, [{ nodeName: 'Old', kind: 'mark-removed', was: 'src/gone.ts:1' }]);
    const twice = applyDriftUpdates(once, [{ nodeName: 'Old', kind: 'mark-removed', was: 'src/gone.ts:1' }]);
    expect(compile(twice).nodes.find((n) => n.name === 'Old')?.note).toBe(REMOVED_NOTE);
  });
});
