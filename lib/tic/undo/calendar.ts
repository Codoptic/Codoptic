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

export const fingerprintOf = (item: Partial<CalendarSnapshot>): string =>
  JSON.stringify([item.title ?? '', item.start ?? '', item.end ?? '', item.location ?? '', item.notes ?? '', item.calendar ?? '']);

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
        async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
          const id = typeof input.id === 'string' ? input.id : '';
          const copy = id ? await snapshot(id).catch(() => undefined) : undefined;
          const outcome = await tool.run(input, context);
          if (outcome.failed || !copy) return outcome;
          await recordChange(ticId, { kind: 'calendar_removed', eventId: id, copy: { ...copy }, invited: false, at: now(), label: copy.title || 'event' });
          return { ...outcome, text: `${outcome.text} Reply Undo to add it back for ${CHANGE_UNDO_DAYS} days; it gets a new id.` };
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
        const current = await snapshot(change.eventId).catch(() => undefined);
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
      const outcome = await addBack.run({ title: copy.title, start: copy.start, end: copy.end, location: copy.location, notes: copy.notes, invitees: [] }, context);
      if (outcome.failed) return outcome;
      await setChangeState(ticId, change.id, 'undone');
      return { text: `Added “${copy.title}” back to the calendar. It has a new id.`, private: true };
    },
  };

  return [...wrapped, undo];
}

const byNameOf = (tools: TicTool[], name: string) => tools.find((tool) => tool.spec.name === name);
