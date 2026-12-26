import { describe, expect, it } from 'vitest';
import { redactSecretText, resetSecretCache, scrubbedChildEnv } from '../secrets';

describe('scrubbedChildEnv', () => {
  it('does not hand a project the port Codoptic listens on (live probe P26)', () => {
    expect(scrubbedChildEnv({ PATH: '/bin', PORT: '3204' } as never).PORT).toBeUndefined();
    expect(scrubbedChildEnv({ PATH: '/bin' } as never, { PORT: '4000' }).PORT).toBe('4000');
  });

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
    'sk_live_abcdefghijklmnop1234',
    'rk_test_abcdefghijklmnop1234',
    'npm_abcdefghijklmnopqrstuvwxyz0123456789',
    'SG.abcdefghijklmnop.qrstuvwxyz0123456789',
    'ya29.a0AfH6SMBabcdefghijklmnopqrstuv',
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

describe('credentials inside a URL', () => {
  it('removes the password and user, and keeps the host', () => {
    resetSecretCache();
    expect(redactSecretText('DATABASE_URL=postgres://app:hunter2hunter2@db.example.com/prod', {} as never)).toBe('DATABASE_URL=[REDACTED]db.example.com/prod');
    expect(redactSecretText('git clone https://bot:ghtoken123@git.example.com/repo.git', {} as never)).toBe('git clone [REDACTED]git.example.com/repo.git');
  });
  it('leaves an address without a password alone', () => {
    expect(redactSecretText('open https://example.com/a?b=c and mailto:me@example.com', {} as never)).toBe('open https://example.com/a?b=c and mailto:me@example.com');
  });
});

describe('secrets written as JSON', () => {
  it('removes the value and keeps the shape', () => {
    expect(redactSecretText('{"smtp":{"user":"me","pass":"hunter2hunter2"},"client_secret": "abc def ghi"}', {} as never))
      .toBe('{"smtp":{"user":"me","pass":"[REDACTED]"},"client_secret": "[REDACTED]"}');
    expect(redactSecretText('DB_PASS=hunter2hunter2', {} as never)).toBe('DB_PASS=[REDACTED]');
  });
  it('leaves versions, counts and test results alone', () => {
    for (const text of ['"generate-password": "^1.7.1"', '"js-token": "10.0.21"', '"max_tokens": 4096', '"tokens": "12"', '42 pass, 0 fail', 'pass: 42']) {
      expect(redactSecretText(text, {} as never)).toBe(text);
    }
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
