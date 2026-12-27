import { describe, expect, it } from 'vitest';
import { longSleepSeconds, sleepHint } from '../loopJournal/sleepHint';

describe('long sleeps in a foreground command', () => {
  it('finds a sleep over a minute, in seconds, minutes or hours', () => {
    expect(longSleepSeconds('sleep 90 && echo done')).toBe(90);
    expect(longSleepSeconds('npm test; sleep 2m')).toBe(120);
    expect(longSleepSeconds('echo start | sleep 1h')).toBe(3600);
    expect(longSleepSeconds('while true; do curl -s localhost:3000; sleep 300; done')).toBe(300);
  });

  it('leaves short sleeps and other words alone', () => {
    expect(longSleepSeconds('sleep 30')).toBeNull();
    expect(longSleepSeconds('sleep 60')).toBeNull();
    expect(longSleepSeconds('echo "sleeping 999"; ls sleepover_app')).toBeNull();
    expect(longSleepSeconds('npm test')).toBeNull();
  });

  it('hints once per conversation, and never for another', () => {
    const first = sleepHint('hint-s1', 'sleep 120');
    expect(first).toMatch(/wait_for/);
    expect(sleepHint('hint-s1', 'sleep 120')).toBe('');
    expect(sleepHint('hint-s2', 'sleep 120')).toMatch(/monitor/);
    expect(sleepHint('hint-s3', 'npm test')).toBe('');
  });
});
