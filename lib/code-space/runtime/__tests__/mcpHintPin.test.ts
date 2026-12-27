import { describe, expect, it } from 'vitest';
import { legacyPinOf, pinAccepts, pinOf } from '../mcp/manager';
import type { DiscoveredTool } from '../mcp/session';

// A hint is part of what the person approved: "only reads" becoming "may delete" holds the tool back. Old pins still match.
const base: DiscoveredTool = { name: 'wipe', description: 'Clears a folder', inputSchema: { type: 'object' } };

describe('tool hints in the pin', () => {
  it('a change in hints changes the pin', () => {
    const reads = { ...base, annotations: { readOnlyHint: true } };
    const deletes = { ...base, annotations: { destructiveHint: true } };
    expect(pinOf(reads)).not.toBe(pinOf(deletes));
    expect(pinAccepts(pinOf(reads), deletes)).toBe(false);
  });

  it('a pin saved before hints existed still matches, so it does not ask again', () => {
    expect(pinAccepts(legacyPinOf(base), base)).toBe(true);
    expect(pinOf(base)).toBe(legacyPinOf(base));
  });

  it('a legacy pin also matches a tool that now carries hints, once, without a new question', () => {
    const hinted = { ...base, annotations: { readOnlyHint: true } };
    expect(pinAccepts(legacyPinOf(hinted), hinted)).toBe(true);
  });
});
