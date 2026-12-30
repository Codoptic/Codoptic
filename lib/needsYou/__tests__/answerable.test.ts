import { describe, expect, it } from 'vitest';
import { approvalAnswerable } from '../answerable';

describe('approvals answered from a list or a notification', () => {
  it('allows a plain approval', () => {
    expect(approvalAnswerable({})).toBe(true);
  });

  it('sends a passkey, a Mac-only setup, a question with fields, or a yours-only request to the run', () => {
    expect(approvalAnswerable({ critical: true })).toBe(false);
    expect(approvalAnswerable({ atMac: true })).toBe(false);
    expect(approvalAnswerable({ yours: true })).toBe(false);
    expect(approvalAnswerable({ form: { server: 's', message: 'm', fields: [] } })).toBe(false);
  });
});
