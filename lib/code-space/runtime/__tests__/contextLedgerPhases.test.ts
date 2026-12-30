import { describe, expect, it } from 'vitest';
import { ContextLedger } from '../contextLedger';

// A run has more than one phase (the one before a confirmation and the resumed one), each with its own ledger object.
// Their entries are stored by id, so ids from different phases of the same run must not collide.
describe('context ledger ids across the phases of one run', () => {
  it('gives entries of two ledgers for the same run different ids', () => {
    const before = new ContextLedger('run_1');
    const first = before.add({ kind: 'decision', summary: 'main decision' });
    const resumed = new ContextLedger('run_1');
    const second = resumed.add({ kind: 'decision', summary: 'resumed decision' });
    expect(second.id).not.toBe(first.id);
  });

  it('keeps numbering entries within one ledger', () => {
    const ledger = new ContextLedger('run_2');
    const a = ledger.add({ kind: 'decision', summary: 'a' });
    const b = ledger.add({ kind: 'decision', summary: 'b' });
    expect(a.id).not.toBe(b.id);
  });
});
