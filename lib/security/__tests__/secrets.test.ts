import { describe, expect, it } from 'vitest';
import { redactSecretText, resetSecretCache, scrubbedChildEnv } from '../secrets';

describe('scrubbedChildEnv', () => {
  it("drops Codoptic's own process settings, so a project's npm install keeps its devDependencies", () => {
    const env = scrubbedChildEnv({ PATH: '/bin', NODE_ENV: 'production', NEXT_RUNTIME: 'nodejs', __NEXT_PRIVATE_ORIGIN: 'x', npm_package_name: 'codoptic', npm_lifecycle_event: 'start', npm_config_cache: '/c' } as never, { TERM: 'xterm' });
    expect(env).toEqual({ PATH: '/bin', npm_config_cache: '/c', TERM: 'xterm' });
    // A caller that means to set it still can.
    expect(scrubbedChildEnv({ PATH: '/bin' } as never, { NODE_ENV: 'test' }).NODE_ENV).toBe('test');
  });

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

describe('scrubbedChildEnv by value and by *_KEY names (audit T8)', () => {
  it('drops a credential stored under an innocuous name, and FOO_KEY style names', async () => {
    const { scrubbedChildEnv } = await import('../secrets');
    const env = scrubbedChildEnv({
      PATH: '/usr/bin',
      FR_POOL_1: 'sk-fr-' + 'a1b2c3d4e5f6a7b8c9d0e1f2',
      NVIDIA_KEY_2: 'whatever-value',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      HOME: '/Users/x',
    } as unknown as NodeJS.ProcessEnv);
    expect(env).toEqual({ PATH: '/usr/bin', SSH_AUTH_SOCK: '/tmp/agent.sock', HOME: '/Users/x' });
  });
});
