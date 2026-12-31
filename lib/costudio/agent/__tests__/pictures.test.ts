import { describe, expect, it } from 'vitest';
import { pictureWords } from '../pictures';

describe('pictureWords: a picture never asks the picture maker for words', () => {
  it('rewrites a sign away when that is all it takes, so the storefront stays', () => {
    expect(pictureWords('A welcoming bakery storefront sign on Hill Street in the morning light')).toEqual({
      text: 'A welcoming bakery storefront on Hill Street in the morning light',
      refused: null,
      changed: true,
    });
  });

  it('takes out quoted words and the words that introduce them', () => {
    const r = pictureWords('A shop front with a sign that says "Open 6am" above the door');
    expect(r.text).not.toMatch(/Open|6am|says|"/);
    expect(r.text).toMatch(/^A shop front/);
    expect(r.refused).toBeNull();
  });

  it('refuses a picture that is about words, numbers or a screen, because a rewrite would lose its point', () => {
    expect(pictureWords('A menu board listing the bread prices').refused).toMatch(/menu/);
    expect(pictureWords('A letter lying open on the table').refused).toMatch(/letter/);
    expect(pictureWords('A clock on the wall showing 10:30').refused).toMatch(/number/);
    expect(pictureWords('A phone screen with a map on it').refused).toMatch(/screen/);
    expect(pictureWords('A newspaper on the counter').refused).toMatch(/newspaper/);
  });

  it('leaves a picture with no words alone', () => {
    expect(pictureWords('Golden loaves on a wooden counter in morning light')).toEqual({
      text: 'Golden loaves on a wooden counter in morning light',
      refused: null,
      changed: false,
    });
  });
});
