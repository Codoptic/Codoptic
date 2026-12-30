// @vitest-environment node
/** The phone may read one picture a Code Space run saved, by run and picture id. Nothing else under the code-space routes is open to it. */
import { describe, expect, it } from 'vitest';
import { phoneGetAllowed } from '../gateway';

describe('the phone route for a Code Space picture', () => {
  it('opens only the run-and-picture-id address', () => {
    expect(phoneGetAllowed('/api/phone/code-space/pictures/run-abc123/pic-abc123')).toBe(true);
  });

  it('keeps every other code-space and file address shut', () => {
    for (const address of [
      '/api/phone/code-space/assets?rootPath=/Users/x&path=a.png',
      '/api/code-space/assets?rootPath=/Users/x&path=a.png',
      '/api/phone/code-space/pictures/run-abc123',
      '/api/phone/code-space/pictures/run-abc123/pic-abc123/extra',
      '/api/phone/code-space/pictures/run-abc123/..%2f..%2fsecret',
      '/api/phone/code-space/pictures/run-abc123/..',
      '/api/phone/code-space/pictures/run%2e%2e/pic-abc123',
    ]) expect([address, phoneGetAllowed(address)]).toEqual([address, false]);
  });
});
