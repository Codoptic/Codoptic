import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeTiming, nextOccurrence, TimingSchema, type Timing } from '../timing';

// The Mac's zone decides the clock times, so the tests pin Sydney, which has daylight saving in April and October.
const saved = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Australia/Sydney';
});
afterAll(() => {
  if (saved === undefined) delete process.env.TZ;
  else process.env.TZ = saved;
});

const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const local = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

describe('nextOccurrence', () => {
  it('runs a daily time later the same day, or on the next day once it has passed', () => {
    const daily: Timing = { kind: 'daily', time: '09:00' };
    expect(local(nextOccurrence(daily, at(2026, 6, 10, 8))!)).toBe('2026-06-10 09:00');
    expect(local(nextOccurrence(daily, at(2026, 6, 10, 9))!)).toBe('2026-06-11 09:00');
    expect(local(nextOccurrence(daily, at(2026, 6, 10, 23))!)).toBe('2026-06-11 09:00');
  });

  it('skips the weekend for weekdays', () => {
    const weekdays: Timing = { kind: 'weekdays', time: '09:00' };
    // Friday 12 June 2026 after 09:00 goes to Monday 15 June.
    expect(local(nextOccurrence(weekdays, at(2026, 6, 12, 10))!)).toBe('2026-06-15 09:00');
    // Saturday goes to Monday too.
    expect(local(nextOccurrence(weekdays, at(2026, 6, 13, 6))!)).toBe('2026-06-15 09:00');
  });

  it('runs a weekly day at its time, this week or next', () => {
    const wednesday: Timing = { kind: 'weekly', day: 3, time: '08:00' };
    // 10 June 2026 is a Wednesday.
    expect(local(nextOccurrence(wednesday, at(2026, 6, 10, 7))!)).toBe('2026-06-10 08:00');
    expect(local(nextOccurrence(wednesday, at(2026, 6, 10, 8, 30))!)).toBe('2026-06-17 08:00');
  });

  it('counts every N minutes from the anchor, in real elapsed time', () => {
    const every30: Timing = { kind: 'every', minutes: 30 };
    const anchor = at(2026, 6, 10, 10);
    expect(local(nextOccurrence(every30, anchor, anchor)!)).toBe('2026-06-10 10:30');
    expect(local(nextOccurrence(every30, anchor + 29 * 60_000, anchor)!)).toBe('2026-06-10 10:30');
    expect(local(nextOccurrence(every30, anchor + 30 * 60_000, anchor)!)).toBe('2026-06-10 11:00');
    // Long after the anchor: the next step after now, not a backlog.
    expect(local(nextOccurrence(every30, at(2026, 6, 10, 14, 10), anchor)!)).toBe('2026-06-10 14:30');
    // Before the anchor (the clock moved back): the first step after the anchor.
    expect(nextOccurrence(every30, anchor - 60 * 60_000, anchor)).toBe(anchor + 30 * 60_000);
  });

  it('keeps every-N-hours spaced by real time across a daylight-saving change', () => {
    // Sydney moves clocks forward on 4 October 2026 at 02:00. Two hours of real time later is 4 hours of wall clock.
    const every2h: Timing = { kind: 'every', minutes: 120 };
    const anchor = at(2026, 10, 4, 1);
    const next = nextOccurrence(every2h, anchor, anchor)!;
    expect(next - anchor).toBe(2 * 60 * 60_000);
  });

  it('runs a one-off once, and never again after it has passed', () => {
    const once: Timing = { kind: 'once', at: '2026-06-10T15:45' };
    expect(nextOccurrence(once, at(2026, 6, 10, 9))).toBe(at(2026, 6, 10, 15, 45));
    expect(nextOccurrence(once, at(2026, 6, 10, 15, 45))).toBeNull();
    expect(nextOccurrence(once, at(2026, 6, 11, 9))).toBeNull();
  });

  it('keeps a daily time at its clock time when a daylight-saving change moves the clock forward', () => {
    // 02:30 does not exist on 4 October 2026 in Sydney. It runs at the first moment after the gap, once.
    const daily: Timing = { kind: 'daily', time: '02:30' };
    const first = nextOccurrence(daily, at(2026, 10, 3, 12))!;
    expect(local(first)).toBe('2026-10-04 03:30');
    expect(local(nextOccurrence(daily, first)!)).toBe('2026-10-05 02:30');
  });

  it('runs a repeated clock time once when the clocks move back', () => {
    // 02:30 happens twice on 5 April 2026 in Sydney. The first instance is picked, and the second never is.
    const daily: Timing = { kind: 'daily', time: '02:30' };
    const first = nextOccurrence(daily, at(2026, 4, 4, 12))!;
    expect(local(first)).toBe('2026-04-05 02:30');
    expect(local(nextOccurrence(daily, first)!)).toBe('2026-04-06 02:30');
  });
});

describe('TimingSchema', () => {
  it('accepts each kind and refuses bad clock times, short intervals and unknown days', () => {
    expect(TimingSchema.safeParse({ kind: 'daily', time: '09:00' }).success).toBe(true);
    expect(TimingSchema.safeParse({ kind: 'daily', time: '9am' }).success).toBe(false);
    expect(TimingSchema.safeParse({ kind: 'daily', time: '24:00' }).success).toBe(false);
    expect(TimingSchema.safeParse({ kind: 'every', minutes: 4 }).success).toBe(false);
    expect(TimingSchema.safeParse({ kind: 'every', minutes: 30 }).success).toBe(true);
    expect(TimingSchema.safeParse({ kind: 'weekly', day: 7, time: '09:00' }).success).toBe(false);
    expect(TimingSchema.safeParse({ kind: 'once', at: '2026-06-10 15:45' }).success).toBe(false);
    expect(TimingSchema.safeParse({ kind: 'daily', time: '09:00', zone: 'UTC' }).success).toBe(false);
  });
});

describe('describeTiming', () => {
  it('says the timing in plain words', () => {
    expect(describeTiming({ kind: 'every', minutes: 60 })).toBe('Every hour');
    expect(describeTiming({ kind: 'every', minutes: 180 })).toBe('Every 3 hours');
    expect(describeTiming({ kind: 'every', minutes: 15 })).toBe('Every 15 minutes');
    expect(describeTiming({ kind: 'weekdays', time: '08:15' })).toBe('Weekdays at 08:15');
    expect(describeTiming({ kind: 'weekly', day: 1, time: '09:00' })).toBe('Every Monday at 09:00');
  });
});
