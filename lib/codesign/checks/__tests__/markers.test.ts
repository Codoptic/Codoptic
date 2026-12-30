import { describe, expect, it } from 'vitest';
import { markerIn } from '../content';

describe('markers never reach a board (item 3)', () => {
  it.each([
    ['[PLACEHOLDER: venue address]'],
    ['[PLACEHOLDER]'],
    ['{{ event.date }}'],
    ['Growth XX%'],
    ['Lorem ipsum dolor sit amet'],
    ['[TBC]'],
    ['[Happy dog walking in Maplewood park]'],
    ['PROBE PHOTO HERE'],
    ['insert logo here'],
  ])('finds %s', (words) => {
    expect(markerIn(`Some copy ${words} more`)).not.toBeNull();
  });

  it('lets real words, numbers and brackets used for prose through', () => {
    expect(markerIn('Tickets $25 at the door (members free) — 12% off')).toBeNull();
    expect(markerIn('Fri 12 June, doors 7pm')).toBeNull();
  });
});
