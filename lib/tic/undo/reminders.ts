/**
 * Reminder changes Tic makes can be taken back for 30 days: a reminder Tic added is deleted, and a reminder Tic marked done is
 * marked not done again. Undoing Tic's own change needs no extra question. The item must still be as Tic left it.
 */
import type { TicTool, ToolContext, ToolOutcome, ToolAction } from '../tool';
import { reminderReopenById, reminderRemove, reminderSnapshot, type JxaRunner, type ReminderSnapshot } from '../connectors/apple';
import { openChange, recordChange, setChangeState, CHANGE_UNDO_DAYS } from './changes';

const ID_IN_REPLY = /\(id ([^)]+)\)/;

export const reminderFingerprint = (item: Partial<ReminderSnapshot>): string =>
  JSON.stringify([item.title ?? '', item.due ?? '', item.notes ?? '', item.list ?? '']);

export interface ReminderUndoDeps {
  /** The runner the Reminders scripts use; the same one the reminder tools were made with. */
  runner: JxaRunner;
  now?: () => number;
}

/** Wraps the reminder tools so each change is recorded, and adds reminder_undo. */
export function withReminderUndo(ticId: string, tools: TicTool[], deps: ReminderUndoDeps): TicTool[] {
  const now = deps.now ?? (() => Date.now());
  const byName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const add = byName.get('reminder_add');
  const done = byName.get('reminder_done');

  const wrapped = tools.map((tool): TicTool => {
    if (tool === add) {
      return {
        ...tool,
        async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
          const outcome = await tool.run(input, context);
          const id = ID_IN_REPLY.exec(outcome.text)?.[1];
          if (outcome.failed || !id) return outcome;
          const found = await reminderSnapshot(id, deps.runner).catch(() => undefined);
          await recordChange(ticId, { kind: 'reminder_added', eventId: id, fingerprint: found ? reminderFingerprint(found) : undefined, invited: false, at: now(), label: String(input.title ?? 'reminder') });
          return { ...outcome, text: `${outcome.text} Reply Undo to take it back for ${CHANGE_UNDO_DAYS} days.` };
        },
      };
    }
    if (tool === done) {
      return {
        ...tool,
        async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
          const id = typeof input.id === 'string' ? input.id : '';
          // The state is read first. If Reminders cannot be read, the reminder is not changed: the change could not be taken back.
          let before: ReminderSnapshot | undefined;
          try {
            before = id ? await reminderSnapshot(id, deps.runner) : undefined;
          } catch {
            return { text: 'Reminders could not be read, so the reminder was left as it is.', failed: true, private: true };
          }
          const outcome = await tool.run(input, context);
          if (outcome.failed || !before || before.completed) return outcome;
          await recordChange(ticId, { kind: 'reminder_done', eventId: id, fingerprint: reminderFingerprint(before), invited: false, at: now(), label: before.title || 'reminder' });
          return { ...outcome, text: `${outcome.text} Reply Undo to mark it not done again.` };
        },
      };
    }
    return tool;
  });

  const undo: TicTool = {
    spec: {
      name: 'reminder_undo',
      description: `Take back the last reminder change Tic made, or the one named: a reminder Tic added is deleted, and one Tic marked done is marked not done again. Works for ${CHANGE_UNDO_DAYS} days, and only while the reminder is as Tic left it.`,
      inputSchema: { type: 'object', properties: { change: { type: 'string', description: 'Optional. The change to take back. Leave out for the last one.' } }, required: [], additionalProperties: false },
    },
    describe: () => ({ kind: 'change', preview: 'Take back the last reminder change.' }),
    async assess(input): Promise<ToolAction> {
      const change = await openChange(ticId, typeof input.change === 'string' ? input.change : undefined, now(), 'reminder');
      if (!change) return { kind: 'read', preview: `Nothing to take back in Reminders from the last ${CHANGE_UNDO_DAYS} days.` };
      if (change.kind === 'reminder_added') return { kind: 'change', target: change.eventId, preview: `Delete the reminder Tic added: “${change.label}”.` };
      return { kind: 'change', target: change.eventId, preview: `Mark the reminder “${change.label}” not done again.` };
    },
    async run(input: Record<string, unknown>): Promise<ToolOutcome> {
      const change = await openChange(ticId, typeof input.change === 'string' ? input.change : undefined, now(), 'reminder');
      if (!change) return { text: `Nothing to take back in Reminders from the last ${CHANGE_UNDO_DAYS} days.`, failed: true, private: true };
      // A read that fails is not the same as a reminder that is gone: the change stays open and nothing is changed.
      let current: ReminderSnapshot | undefined;
      try {
        current = await reminderSnapshot(change.eventId, deps.runner);
      } catch {
        return { text: 'Reminders could not be read, so the reminder was left as it is. Try again in a moment.', failed: true, private: true };
      }
      if (!current) {
        await setChangeState(ticId, change.id, 'undone');
        return { text: `The reminder “${change.label}” is already gone.`, private: true };
      }
      if (change.fingerprint && reminderFingerprint(current) !== change.fingerprint) {
        return { text: `“${change.label}” has changed since Tic made the change, so it is left as it is.`, private: true };
      }
      if (change.kind === 'reminder_added') {
        const removed = await reminderRemove(change.eventId, deps.runner).catch(() => false);
        if (!removed) return { text: `Could not delete “${change.label}”.`, failed: true, private: true };
        await setChangeState(ticId, change.id, 'undone');
        return { text: `Deleted the reminder “${change.label}”.`, private: true };
      }
      if (current.completed !== true) {
        await setChangeState(ticId, change.id, 'undone');
        return { text: `“${change.label}” is already not done.`, private: true };
      }
      const reopened = await reminderReopenById(change.eventId, deps.runner).catch(() => false);
      if (!reopened) return { text: `Could not mark “${change.label}” not done.`, failed: true, private: true };
      await setChangeState(ticId, change.id, 'undone');
      return { text: `Marked “${change.label}” not done again.`, private: true };
    },
  };

  return [...wrapped, undo];
}
