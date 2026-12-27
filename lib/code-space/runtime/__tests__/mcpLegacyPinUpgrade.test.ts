import { describe, expect, it } from 'vitest';
import { legacyPinOf, legacyPinsToUpgrade, pinOf } from '../mcp/manager';
import type { DiscoveredTool } from '../mcp/session';

// D: a legacy pin that matches is replaced by the current pin at once, so a later hint change asks again.
const base: DiscoveredTool = { name: 'wipe', description: 'Clears a folder', inputSchema: { type: 'object' } };
const hinted: DiscoveredTool = { ...base, annotations: { readOnlyHint: true } };

describe('legacy pins are upgraded when they match', () => {
  it('a matching legacy pin is replaced by the current pin', () => {
    const upgrade = legacyPinsToUpgrade({ wipe: legacyPinOf(hinted) }, [hinted]);
    expect(upgrade).toEqual({ wipe: pinOf(hinted) });
  });

  it('after the upgrade, a change to destructive is not accepted by the old pin', () => {
    const upgraded = legacyPinsToUpgrade({ wipe: legacyPinOf(hinted) }, [hinted]);
    const deletes: DiscoveredTool = { ...base, annotations: { destructiveHint: true } };
    expect(upgraded.wipe).not.toBe(pinOf(deletes));
  });

  it('a current pin, or a pin that matches nothing, is left alone', () => {
    expect(legacyPinsToUpgrade({ wipe: pinOf(hinted) }, [hinted])).toEqual({});
    expect(legacyPinsToUpgrade({ wipe: 'other' }, [hinted])).toEqual({});
  });
});
