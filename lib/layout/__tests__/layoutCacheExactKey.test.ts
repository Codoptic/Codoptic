import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { diagramHash } from '../layoutCache';

describe('layout cache key', () => {
  it('keeps the full diagram text, so different diagrams never share a key', () => {
    const a = compile('Billing Service\nLedger\nBilling Service > Ledger');
    const b = compile('Billing Service\nLedger\nLedger > Billing Service');
    const keyA = diagramHash(a, { direction: 'DOWN' });
    const keyB = diagramHash(b, { direction: 'DOWN' });
    expect(a.edges.length).toBe(1);
    expect(keyA).not.toEqual(keyB);
    expect(keyA.length).toBeGreaterThan(10);
    expect(keyA).toContain('"Billing Service"');
  });
});
