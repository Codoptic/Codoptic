import { describe, expect, it } from 'vitest';
import { redactSecretText, resetSecretCache, scrubbedChildEnv } from '../secrets';

describe('scrubbedChildEnv', () => {
  it('drops credential variables and keeps the rest', () => {
    const env = scrubbedChildEnv({ PATH: '/bin', HOME: '/h', FREE_ROUTER_API_KEY_3: 'x', MONGODB_URI: 'y', SSH_AUTH_SOCK: '/s' } as never, { TERM: 'xterm' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', SSH_AUTH_SOCK: '/s', TERM: 'xterm' });
  });
});

describe('redactSecretText', () => {
  it('removes literal server key values whatever their shape', () => {
    resetSecretCache();
    const env = { WEIRD_API_KEY: "'zz-unusual-shape-1234567890'" } as never;
    expect(redactSecretText('got zz-unusual-shape-1234567890 back', env)).toBe('got [REDACTED] back');
  });

  it.each([
    'sk-fr-FAKEfakeFAKEfakeFAKEfake0000',
    'nvapi-abcdefghijklmnopqrstuvwxyz012345',
    'AIzaSyA1234567890abcdefghijklmnopqrstu',
    'gsk_abcdefghijklmnopqrstuvwxyz',
    'github_pat_abcdefghijklmnopqrstuvwxyz',
  ])('removes key shape %s', (key) => {
    resetSecretCache();
    expect(redactSecretText(`value ${key} end`, {} as never)).toBe('value [REDACTED] end');
  });

  it('removes assignments and bearer headers', () => {
    resetSecretCache();
    expect(redactSecretText('FREE_ROUTER_API_KEY=abc123def456 Authorization: Bearer abcdefghijklmnop', {} as never))
      .toBe('FREE_ROUTER_API_KEY=[REDACTED] Authorization: Bearer [REDACTED]');
  });
});
