/**
 * Calendar changes Tic makes can be taken back, for 30 days, while the event is as Tic left it. Tic keeps a copy of an event
 * before it removes it, and the id and details of one it adds. Reminders cannot be taken back: the tools have no way to
 * delete a reminder or mark it not done, so Tic says so instead of offering an undo.
 */
import type { TicTool, ToolContext, ToolOutcome, ToolAction } from '../tool';
import { calendarSnapshot, type CalendarSnapshot } from '../connectors/apple';
import { openChange, recordChange, setChangeState, CHANGE_UNDO_DAYS } from './changes';

export interface CalendarUndoDeps {
  snapshot?: (id: string) => Promise<CalendarSnapshot | undefined>;
  now?: () => number;
}

/**
 * The weekday an event starts on, as the person would say it ("Friday"). Calendar's script gives the start in UTC ("…Z"), so
 * that one is read in the Mac's own time zone: read as written, an event on Saturday morning in Sydney was called Friday, and
 * "delete my Friday event" could have named the wrong one. A start with its own offset, or none, keeps the date it was written
 * with. Undefined when the start has no date in it.
 */
export const dayNameOf = (start: string): string | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(start);
  if (!match) return undefined;
  const utc = /Z$/i.test(start);
  const date = utc ? new Date(start) : new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return undefined;
  return new Intl.DateTimeFormat('en-AU', { weekday: 'long', ...(utc ? {} : { timeZone: 'UTC' }) }).format(date);
};

export const fingerprintOf = (item: Partial<CalendarSnapshot>): string =>
  JSON.stringify([item.title ?? '', item.start ?? '', item.end ?? '', item.location ?? '', item.notes ?? '', item.calendar ?? '']);

/** The connector on its own cannot take a removal back; with this wrapper Tic can, so its warning is put right. A repeating event keeps it. */
const CAN_ADD_BACK = `Tic can add it back for ${CHANGE_UNDO_DAYS} days, without its alerts or guests.`;
const putRight = (text: string) => text.replace(/It cannot be undone by Tic\.|Tic cannot bring it back\.$/, CAN_ADD_BACK);

/** The id a calendar add reports in its reply: "(id …)". Read from the reply the connector already writes. */
const ID_IN_REPLY = /\(id ([^)]+)\)/;

/**
 * Wraps the calendar tools so each add and removal is recorded, and adds the calendar_undo tool. Every other tool is left as it
 * was. The connector's own describe and approval rules are kept: a removal still asks, and so does an undo that deletes.
 */
export function withCalendarUndo(ticId: string, tools: TicTool[], deps: CalendarUndoDeps = {}): TicTool[] {
  const snapshot = deps.snapshot ?? ((id: string) => calendarSnapshot(id));
  const now = deps.now ?? (() => Date.now());
  const byName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const add = byName.get('calendar_add');
  const removal = byName.get('calendar_delete');

  const wrapped = tools.map((tool): TicTool => {
    if (tool === add) {
      return {
        ...tool,
        async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
          const outcome = await tool.run(input, context);
          const id = ID_IN_REPLY.exec(outcome.text)?.[1];
          if (outcome.failed || !id) return outcome;
          const found = await snapshot(id).catch(() => undefined);
          const invited = Array.isArray(input.invitees) && input.invitees.length > 0;
          await recordChange(ticId, { kind: 'calendar_added', eventId: id, fingerprint: found ? fingerprintOf(found) : undefined, invited, at: now(), label: String(input.title ?? 'event') });
          const notice = invited ? ' Invitations already sent cannot be taken back.' : '';
          return { ...outcome, text: `${outcome.text}${notice} Reply Undo to take it back for ${CHANGE_UNDO_DAYS} days.` };
        },
      };
    }
    if (tool === removal) {
      return {
        ...tool,
        spec: { ...tool.spec, description: putRight(tool.spec.description) },
        ...(tool.detail
          ? { detail: async (input: Record<string, unknown>) => {
              const text = await tool.detail?.(input);
              return text && !/It repeats:/.test(text) ? putRight(text) : text;
            } }
          : {}),
        // What the person's own words must name for a removal to run without a second question (asked.ts): the event's title,
        // or the day it falls on. A repeating event, or one with guests, cannot be taken back, so it keeps asking.
        async assess(input: Record<string, unknown>, facts?: { private?: boolean }, scope?: { ticId?: string; goal?: string }): Promise<ToolAction> {
          const base = tool.assess ? await tool.assess(input, facts, scope) : tool.describe(input);
          const id = typeof input.id === 'string' ? input.id : '';
          const copy = id ? await snapshot(id).catch(() => undefined) : undefined;
          if (!copy || base.kind !== 'delete') return base;
          const day = dayNameOf(copy.start);
          const reversible = !copy.recurring && copy.attendees.length === 0;
          const preview = base.preview && !copy.recurring ? putRight(base.preview) : base.preview;
          return { ...base, preview, asked: { kind: 'delete', items: [copy.title], ...(day ? { set: day } : {}), reversible } };
        },
        async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
          const id = typeof input.id === 'string' ? input.id : '';
          // The copy is taken first. If Calendar cannot be read, the event is not removed: removing it would leave nothing to undo.
          let copy: CalendarSnapshot | undefined;
          try {
            copy = id ? await snapshot(id) : undefined;
          } catch {
            return { text: 'Calendar could not be read, so the event was not removed.', failed: true, private: true };
          }
          const outcome = await tool.run(input, context);
          if (outcome.failed || !copy) return outcome;
          await recordChange(ticId, { kind: 'calendar_removed', eventId: id, copy: { ...copy }, invited: false, at: now(), label: copy.title || 'event' });
          const repeat = copy.recurring ? ' It repeated: every repeat is gone, and Tic cannot bring them back.' : '';
          return { ...outcome, text: `${outcome.text}${repeat} Reply Undo to add it back for ${CHANGE_UNDO_DAYS} days; it gets a new id.` };
        },
      };
    }
    return tool;
  });

  const undo: TicTool = {
    spec: {
      name: 'calendar_undo',
      description: `Take back the last calendar change Tic made, or the one named: an added event is deleted, a removed one is added back. Works for ${CHANGE_UNDO_DAYS} days, and only while the event is as Tic left it. Reminders cannot be taken back.`,
      inputSchema: { type: 'object', properties: { change: { type: 'string', description: 'Optional. The change to take back. Leave out for the last one.' } }, required: [], additionalProperties: false },
    },
    describe: () => ({ kind: 'change', preview: 'Take back the last calendar change.' }),
    async assess(input): Promise<ToolAction> {
      const change = await openChange(ticId, typeof input.change === 'string' ? input.change : undefined, now(), 'calendar');
      if (!change) return { kind: 'read', preview: `Nothing to take back in the calendar from the last ${CHANGE_UNDO_DAYS} days.` };
      if (change.kind === 'calendar_added') {
        return { kind: 'delete', target: change.eventId, preview: `Delete the event Tic added: “${change.label}”.${change.invited ? ' Invitations already sent cannot be taken back.' : ''}` };
      }
      return { kind: 'change', preview: `Add back the event Tic removed: “${change.label}”. It gets a new id.` };
    },
    async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
      const change = await openChange(ticId, typeof input.change === 'string' ? input.change : undefined, now(), 'calendar');
      if (!change) return { text: `Nothing to take back in the calendar from the last ${CHANGE_UNDO_DAYS} days.`, failed: true, private: true };
      if (change.kind === 'calendar_added') {
        // A read that fails is not the same as an event that is gone: the change stays open and nothing is changed.
        let current: CalendarSnapshot | undefined;
        try {
          current = await snapshot(change.eventId);
        } catch {
          return { text: 'Calendar could not be read, so the event was left as it is. Try again in a moment.', failed: true, private: true };
        }
        if (!current) {
          await setChangeState(ticId, change.id, 'undone');
          return { text: 'That event is already gone from the calendar.', private: true };
        }
        if (change.fingerprint && fingerprintOf(current) !== change.fingerprint) {
          return { text: `“${change.label}” has changed since Tic added it, so it is left as it is.`, private: true };
        }
        const removal = byNameOf(tools, 'calendar_delete');
        if (!removal) return { text: 'Calendar deleting is not connected.', failed: true, private: true };
        const outcome = await removal.run({ id: change.eventId }, context);
        if (!outcome.failed) await setChangeState(ticId, change.id, 'undone');
        return outcome;
      }
      const addBack = byNameOf(tools, 'calendar_add');
      if (!addBack || !change.copy) return { text: 'Calendar adding is not connected.', failed: true, private: true };
      const copy = change.copy;
      const text = (key: string) => String(copy[key] ?? '');
      const calendar = text('calendar');
      const outcome = await addBack.run({ title: text('title'), start: text('start'), end: text('end'), location: text('location'), notes: text('notes'), invitees: [], calendar }, context);
      if (outcome.failed) return outcome;
      await setChangeState(ticId, change.id, 'undone');
      // Plainly, what does not come back: guests are not re-invited, alerts are not kept, and repeats are not rebuilt.
      const guests = Array.isArray(copy.attendees) ? (copy.attendees as string[]) : [];
      const lost = [
        guests.length ? `the guests (${guests.join(', ')}), who are not invited again` : '',
        'the alerts',
        copy.recurring ? 'the repeats, so only this one date is back' : '',
      ].filter(Boolean);
      return { text: `Added “${text('title')}” back to your ${calendar || 'default'} calendar. It has a new id. Not put back: ${lost.join('; ')}.`, private: true };
    },
  };

  return [...wrapped, undo];
}

const byNameOf = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name);
