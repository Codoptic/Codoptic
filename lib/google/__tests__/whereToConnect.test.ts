import { describe, expect, it } from 'vitest';
import { clientPair, NOT_CONNECTED, REVOKED } from '../client';
import { fakeSecrets } from './standIn';

// Google's sign-in and client are set on the Plugins page now (the Google card). The words a person reads from Code or Tic must say so,
// not point at "Tic's settings", which Code users do not use.
describe('where a person is told to connect Google', () => {
  it('says the sign-in is on the Plugins page when Google is not connected', () => {
    expect(NOT_CONNECTED).toContain('Plugins page');
    expect(NOT_CONNECTED).not.toContain('Tic');
  });

  it('says the sign-in is on the Plugins page when Google has ended it', () => {
    expect(REVOKED).toContain('Plugins page');
    expect(REVOKED).not.toContain('Tic');
  });

  it('says the client id and secret are on the Plugins page when they are missing', async () => {
    const error = await clientPair({ secrets: fakeSecrets() } as never).catch((e: Error) => e);
    expect(String((error as Error).message)).toContain('Plugins page');
    expect(String((error as Error).message)).not.toContain('Tic');
  });
});
