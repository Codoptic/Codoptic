import { describe, expect, it } from 'vitest';
import { agreementEnd, dayKeyIn, labelOfEnd, startOfDayIn } from '../agents/agreementEnd';
import { blankAgent } from '../agents/agentFile';
import { checkGrant, fingerprintAgent, newGrant, type GrantRequest } from '../agents/grants';

const SYDNEY = 'Australia/Sydney';
const NEW_YORK = 'America/New_York';
const DAY = 86_400_000;

/** A grant that ends at `endsAt`, for the same agent, checked at `now`. */
function grantCovers(endsAt: number, now: number, zone = SYDNEY): boolean {
  const agent = blankAgent({ name: 'Reader', purpose: 'Reads.', instructions: 'Read.', tools: ['gmail_send'], sendsTo: ['sam@example.com'], limits: { minutes: 10, steps: 20, sendsPerDay: 3 } });
  const made = newGrant(agent, { id: 'g', tic: 't', channel: 'email', recipients: ['sam@example.com'], dailyCap: 3, endsAt, now: endsAt - 30 * DAY, fingerprint: fingerprintAgent(agent) });
  if (!made.ok) throw new Error(made.reason);
  const request: GrantRequest = {
    agentId: 't', fingerprint: fingerprintAgent(agent), channel: 'email', recipients: ['sam@example.com'], now, dayKey: dayKeyIn(now, zone),
    private: false, untrusted: false, paused: false,
  };
  return checkGrant(made.grant, request).covers;
}

describe('one end date for an agreement', () => {
  it('names the last day in words, in the person’s time zone, 30 days on', () => {
    const end = agreementEnd(Date.parse('2026-12-31T10:00:00+11:00'), 30, SYDNEY);
    expect(end.label).toBe('30 January 2027');
    expect(labelOfEnd(end.endsAt, SYDNEY)).toBe('30 January 2027');
  });

  it('allows the whole of the last day and refuses from the start of the next', () => {
    const end = agreementEnd(Date.parse('2026-12-31T10:00:00+11:00'), 30, SYDNEY);
    expect(end.endsAt).toBe(Date.parse('2027-01-31T00:00:00+11:00'));
    expect(grantCovers(end.endsAt, Date.parse('2027-01-30T23:59:59+11:00'))).toBe(true);
    expect(grantCovers(end.endsAt, Date.parse('2027-01-31T00:00:00+11:00'))).toBe(false);
  });

  it('agrees around midnight: a yes at 11:59 pm and a send in the early morning use the same day', () => {
    const late = agreementEnd(Date.parse('2026-12-31T23:59:30+11:00'), 30, SYDNEY);
    expect(late.label).toBe('30 January 2027');
    expect(late.endsAt).toBe(Date.parse('2027-01-31T00:00:00+11:00'));
    expect(grantCovers(late.endsAt, Date.parse('2027-01-31T00:00:01+11:00'), SYDNEY)).toBe(false);
  });

  it('counts calendar days across a daylight saving change, not 24-hour periods', () => {
    // New York moves its clocks forward on 14 March 2027, so 14 days on is 15 March, not a fixed number of hours.
    const end = agreementEnd(Date.parse('2027-03-01T12:00:00-05:00'), 14, NEW_YORK);
    expect(end.label).toBe('15 March 2027');
    expect(end.endsAt).toBe(Date.parse('2027-03-16T00:00:00-04:00'));
    expect(startOfDayIn('2027-03-14', NEW_YORK)).toBe(Date.parse('2027-03-14T00:00:00-05:00'));
  });

  it('gives the same label for the stored end as for the card, at every instant of the last day', () => {
    const end = agreementEnd(Date.parse('2026-12-31T10:00:00+11:00'), 30, SYDNEY);
    for (const instant of ['2027-01-30T00:00:00+11:00', '2027-01-30T12:00:00+11:00', '2027-01-30T23:59:59+11:00']) {
      expect(labelOfEnd(end.endsAt, SYDNEY)).toBe('30 January 2027');
      expect(grantCovers(end.endsAt, Date.parse(instant), SYDNEY)).toBe(true);
    }
  });
});
