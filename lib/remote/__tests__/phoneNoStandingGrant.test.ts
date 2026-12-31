import { describe, expect, it } from 'vitest';
import { phonePostAllowed } from '../gateway';

describe('the gateway and the Needs you answers', () => {
  it('lets the list answer routes through the gateway, and nothing wider', () => {
    expect(phonePostAllowed('/api/phone/needs/answer')).toBe(true);
    expect(phonePostAllowed('/api/phone/needs/delivery')).toBe(true);
    expect(phonePostAllowed('/api/phone/needs/answer/extra')).toBe(false);
    expect(phonePostAllowed('/api/phone/code-space/tool-calls/t1/approve')).toBe(false);
  });
});
