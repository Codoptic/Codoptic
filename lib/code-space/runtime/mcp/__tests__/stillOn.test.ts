import { describe, expect, it } from 'vitest';
import type { McpServerSpec } from '../configFile';
import { serverStillOn } from '../stillOn';

const spec = (over: Partial<McpServerSpec> = {}): McpServerSpec => ({ transport: 'stdio', name: 'notes', scope: 'user', command: '/bin/echo', args: ['a'], env: {}, timeoutMs: 1000, ...over }) as McpServerSpec;
const yes = async () => true;

describe('whether a card’s server may still be used', () => {
  it('goes by the list as it is now', async () => {
    expect(await serverStillOn(spec(), [spec()], yes)).toBeNull();
    expect(await serverStillOn(spec(), [], yes)).toContain('no longer in');
    expect(await serverStillOn(spec(), [spec({ scope: 'project' })], yes)).toContain('no longer in');
    expect(await serverStillOn(spec(), [spec({ disabled: true })], yes)).toContain('turned off');
    expect(await serverStillOn(spec(), [spec({ args: ['b'] } as never)], yes)).toContain('set-up changed');
    expect(await serverStillOn(spec(), [spec()], async () => false)).toContain('no longer approved');
  });
});
