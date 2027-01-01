import { describe, expect, it } from 'vitest';
import { followsEnd } from '../followEnd';

// The chat follows its end while the reader is there. A reader who scrolls up is not pulled back down, even while the content
// above or below them grows at the same moment (a growing app card).
describe('does the chat keep following its end (followEnd.ts)', () => {
  const before = { top: 500, height: 2000, view: 400 };

  it('a reader who scrolls up while the content grows leaves the end', () => {
    const next = followsEnd({ atEnd: true, look: before }, { top: 450, height: 2100, view: 400, distanceFromEnd: 1650 }, true);
    expect(next).toBe(false);
  });

  it('a page that moves up because content above shrank, with no scrolling by the reader, keeps the end', () => {
    const next = followsEnd({ atEnd: true, look: before }, { top: 450, height: 1900, view: 400, distanceFromEnd: 1450 }, false);
    expect(next).toBe(true);
  });

  it('a scroll up with no change in size, not from the reader, still leaves the end (as before)', () => {
    const next = followsEnd({ atEnd: true, look: before }, { top: 450, height: 2000, view: 400, distanceFromEnd: 1550 }, false);
    expect(next).toBe(false);
  });

  it('back at the end, it follows again', () => {
    const next = followsEnd({ atEnd: false, look: before }, { top: 1595, height: 2100, view: 400, distanceFromEnd: 20 }, false);
    expect(next).toBe(true);
  });
});
