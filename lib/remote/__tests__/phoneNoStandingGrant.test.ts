import { describe, expect, it } from 'vitest';
import { ActSchema } from '../actions';
import { phonePostAllowed } from '../gateway';

const requestId = 'request-standing-1';

describe('the phone never grants for later', () => {
  it('refuses "always", "until this work ends" and "allow this site" on an approval, even when asked for', () => {
    for (const extra of [{ keep: 'always' }, { keep: 'run' }, { site: true }]) {
      expect(ActSchema.safeParse({ do: 'approve', requestId, toolCallId: 't1', ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it('still takes a plain approval once, and a server form answer', () => {
    expect(ActSchema.safeParse({ do: 'approve', requestId, toolCallId: 't1' }).success).toBe(true);
    expect(ActSchema.safeParse({ do: 'approve', requestId, toolCallId: 't1', values: { folder: 'src' } }).success).toBe(true);
  });

  it('lets the list answer routes through the gateway, and nothing wider', () => {
    expect(phonePostAllowed('/api/phone/needs/answer')).toBe(true);
    expect(phonePostAllowed('/api/phone/needs/delivery')).toBe(true);
    expect(phonePostAllowed('/api/phone/needs/answer/extra')).toBe(false);
    expect(phonePostAllowed('/api/phone/code-space/tool-calls/t1/approve')).toBe(false);
  });
});
