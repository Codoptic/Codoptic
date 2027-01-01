import { describe, expect, it } from 'vitest';
import { requiresApprovalNonce } from '@/lib/security/approvalAuthority';

describe('the Tic always on route', () => {
  it('needs the approval nonce for every write, because it is under /api and not on the short list', () => {
    expect(requiresApprovalNonce('POST', '/api/settings/always-on')).toBe(true);
  });
});
