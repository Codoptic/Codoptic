import { describe, expect, it } from 'vitest';
import { followsEnd } from '../followEnd';

// The chat follows its end while the reader is there. A reader who scrolls up is not pulled back down, even while the content
// above or below them grows at the same moment (a growing app card).
describe('does the chat keep following its end (followEnd.ts)', () => {
  const before = { top: 500, height: 2000, view: 400 };

  it('a reader who scrolls up while the content grows leaves the end', () => {
    const next = followsEnd({ atEnd: true, look: before }, { top: 450, height: 2100, view: 400, distanceFromEnd: 1650 });
    expect(next).toBe(false);
  });

  it('a page that moves up because content above shrank, with no scrolling by the reader, keeps the end', () => {
    const next = followsEnd({ atEnd: true, look: before }, { top: 450, height: 1900, view: 400, distanceFromEnd: 1450 });
    expect(next).toBe(true);
  });

  it('a scroll up with no change in size leaves the end', () => {
    const next = followsEnd({ atEnd: true, look: before }, { top: 450, height: 2000, view: 400, distanceFromEnd: 1550 });
    expect(next).toBe(false);
  });

  it('tells the reader from the page when both move at once', () => {
    // The content got 100 shorter and the reader went up 300: 200 of it is theirs.
    expect(followsEnd({ atEnd: true, look: before }, { top: 200, height: 1900, view: 400, distanceFromEnd: 1300 })).toBe(false);
    // The box got taller (the message box shrank) and the browser moved the chat by as much.
    expect(followsEnd({ atEnd: true, look: before }, { top: 400, height: 2000, view: 500, distanceFromEnd: 1100 })).toBe(true);
  });

  it('leaves the end with the first pixels of a smooth scroll', () => {
    expect(followsEnd({ atEnd: true, look: { top: 1600, height: 2000, view: 400 } }, { top: 1590, height: 2007, view: 400, distanceFromEnd: 17 })).toBe(false);
    expect(followsEnd({ atEnd: true, look: { top: 1600, height: 2000, view: 400 } }, { top: 1599, height: 2000, view: 400, distanceFromEnd: 1 })).toBe(true);
  });

  it('back at the end, it follows again', () => {
    const next = followsEnd({ atEnd: false, look: before }, { top: 1595, height: 2100, view: 400, distanceFromEnd: 20 });
    expect(next).toBe(true);
  });
});
