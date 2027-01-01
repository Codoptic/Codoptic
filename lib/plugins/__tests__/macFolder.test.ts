import { describe, expect, it } from 'vitest';
import { chooseFolderOnMac } from '../macFolder';

describe('the Mac’s folder chooser for an app’s folder', () => {
  it('returns the folder the person chose, as an absolute path without a trailing slash', async () => {
    expect(await chooseFolderOnMac(async () => '/Users/example/Notes/\n')).toEqual({ ok: true, path: '/Users/example/Notes' });
  });

  it('a cancelled chooser changes nothing and says so', async () => {
    const cancelled = async () => {
      throw Object.assign(new Error('User canceled. (-128)'), { code: 1 });
    };
    expect(await chooseFolderOnMac(cancelled)).toEqual({ ok: false, says: 'No folder was chosen. Type the folder instead.' });
  });

  it('a result that is not an absolute path is refused', async () => {
    expect((await chooseFolderOnMac(async () => 'relative/path'))).toMatchObject({ ok: false });
    expect((await chooseFolderOnMac(async () => '/ok\u0000bad'))).toMatchObject({ ok: false });
  });
});
