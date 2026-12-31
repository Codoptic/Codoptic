import { describe, expect, it } from 'vitest';
import { withCalendarUndo } from '../undo/calendar';
import { checkAsked, type AskedFor } from '../asked';
import type { CalendarSnapshot } from '../connectors/apple';
import type { Entry } from '../types';
import type { TicTool, ToolAction, ToolOutcome } from '../tool';

// A Friday in 2027, as Calendar writes a start.
const FRIDAY = '2027-01-08T10:00:00+11:00';
const NOW = Date.UTC(2027, 0, 7, 0, 0);
const event = (over: Partial<CalendarSnapshot> = {}): CalendarSnapshot => ({ id: 'e1', title: 'Budget review (old)', start: FRIDAY, end: FRIDAY, location: '', notes: '', calendar: 'Work', attendees: [], recurring: false, ...over });
const you = (text: string): Entry => ({ id: 'y', at: NOW, role: 'you', text, via: 'mac' });

/** Asks the wrapped removal what it would do, then checks the person's words against that. */
async function askedFor(snapshot: CalendarSnapshot, words: string[]) {
  const removal: TicTool = {
    spec: { name: 'calendar_delete', description: '', inputSchema: { type: 'object', properties: {}, additionalProperties: true } },
    describe: (): ToolAction => ({ kind: 'delete', preview: 'Delete calendar event.' }),
    run: async (): Promise<ToolOutcome> => ({ text: 'Deleted.' }),
  };
  const [wrapped] = withCalendarUndo('tic_test', [removal], { snapshot: async () => snapshot, now: () => NOW }).filter((tool) => tool.spec.name === 'calendar_delete');
  const action = await wrapped!.assess!({ id: snapshot.id }, { private: true });
  const asked = action.asked as AskedFor;
  const result = await checkAsked(asked, words.map((text) => you(text)), { now: NOW });
  return { asked, result };
}

describe('calendar removals and the person’s words', () => {
  it('names the event and its day, so a removal named by its day runs', async () => {
    const { asked, result } = await askedFor(event({ title: 'Standup' }), ['clear my calendar for Friday']);
    expect(asked).toMatchObject({ kind: 'delete', items: ['Standup'], set: 'Friday', reversible: true });
    expect(result.ok).toBe(true);
  });

  it('keeps guests, repeats and a title the words do not name, asking for each', async () => {
    expect((await askedFor(event({ attendees: ['sam@example.com'] }), ['clear my calendar for Friday'])).result.ok).toBe(false);
    expect((await askedFor(event({ recurring: true }), ['clear my calendar for Friday'])).result.ok).toBe(false);
    expect((await askedFor(event(), ['delete budget review'])).result.ok).toBe(false);
  });

  it('keeps two similar titles apart when the words name only one of them', async () => {
    expect((await askedFor(event({ title: 'Budget review' }), ['delete budget review (old)'])).result.ok).toBe(false);
    expect((await askedFor(event({ title: 'Budget review (old)' }), ['delete Budget review (old)'])).result.ok).toBe(true);
  });
});
