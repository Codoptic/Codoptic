/** Every Plugins page action that answers says the page may have changed, so anything that kept a list of apps drops it. */
import { describe, expect, it } from 'vitest';
import { act } from '../service';
import { pluginsVersion } from '../changes';
import { useStateDir } from '@/lib/tic/__tests__/adversary-harness';

useStateDir();

describe('the Plugins page changes', () => {
  it('moves the version on every action, a refused one too', async () => {
    const before = pluginsVersion();
    await act({ do: 'remove', id: 'nothing-here' });
    expect(pluginsVersion()).toBeGreaterThan(before);
  });
});
