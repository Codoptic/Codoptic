import { describe, expect, it } from 'vitest';
import { pastConversations, visibleEntries } from '../conversations';
import type { Entry } from '../types';

let clock = 1_800_000_000_000;
const entry = (part: Partial<Entry> & Pick<Entry, 'role' | 'text'>): Entry => ({ id: `e${clock}`, at: (clock += 1_000), ...part });
const texts = (entries: Entry[]) => entries.map((item) => item.text);

const quietCheckIn = (): Entry[] => [
  entry({ role: 'you', text: 'Look at the open tasks.', via: 'checkin' }),
  entry({ role: 'tool', text: 'Nothing to report.', toolName: 'nothing_to_report' }),
  entry({ role: 'tic', text: 'Nothing needs your attention right now.' }),
];

describe('what a background turn leaves in the chat', () => {
  it('shows neither the instruction nor the reply of a check-in that found nothing', () => {
    const thread = [entry({ role: 'you', text: 'Hi', via: 'mac' }), entry({ role: 'tic', text: 'Hello' }), ...quietCheckIn()];
    expect(texts(visibleEntries(thread))).toEqual(['Hi', 'Hello']);
  });

  it('shows only the message a check-in sent, not its working words', () => {
    const shown = visibleEntries([
      entry({ role: 'you', text: 'Look at the open tasks.', via: 'checkin' }),
      entry({ role: 'tic', text: 'One task is due.' }),
      entry({ role: 'tic', text: 'The report is due today.', via: 'checkin' }),
    ]);
    expect(texts(shown)).toEqual(['The report is due today.']);
  });

  it('shows a routine’s reply, marked with where it came from', () => {
    const shown = visibleEntries([entry({ role: 'you', text: 'Summarise my week.', via: 'routine' }), entry({ role: 'tic', text: 'Quiet week.' })]);
    expect(texts(shown)).toEqual(['Quiet week.']);
    expect(shown[0]!.via).toBe('routine');
  });

  it('keeps a reminder written straight into the chat after a quiet check-in, and the next real exchange', () => {
    const thread = [
      ...quietCheckIn(),
      entry({ role: 'tic', text: 'Reminder: stretch', via: 'routine' }),
      entry({ role: 'you', text: 'Done', via: 'phone' }),
      entry({ role: 'tic', text: 'Good.' }),
    ];
    const shown = visibleEntries(thread);
    expect(texts(shown)).toEqual(['Reminder: stretch', 'Done', 'Good.']);
    expect(shown[2]!.via).toBeUndefined();
  });

  it('hides a brief whose facts made it a note, and leaves a failure note', () => {
    const thread = [
      entry({ role: 'note', text: 'Write the brief. Mail: …', via: 'routine', untrusted: true }),
      entry({ role: 'note', text: 'The model did not answer.', failed: true }),
    ];
    expect(texts(visibleEntries(thread))).toEqual(['The model did not answer.']);
  });

  it('does not title or list a conversation from check-ins alone', () => {
    const later = 10 * 86_400_000;
    const past = [...quietCheckIn(), entry({ role: 'you', text: 'Plan my week', via: 'mac', fresh: true, at: clock + later })];
    expect(pastConversations(past).map((item) => item.title)).not.toContain('Look at the open tasks.');
  });
});
