import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { BRIDGE_SOURCE } from '../bridge';
import { BRIDGE_HASH, PREVIEW_CSP } from '../preview';

it('allows exactly the bridge script the frame carries', () => {
  // When this fails, the bridge has changed: write this value into BRIDGE_HASH, or every board shows without its bridge.
  expect(BRIDGE_HASH).toBe(`sha256-${createHash('sha256').update(BRIDGE_SOURCE, 'utf8').digest('base64')}`);
  expect(PREVIEW_CSP).toContain(BRIDGE_HASH);
});
