import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { constitutionPrefix, NEWEST_NOTE } from '../compactionEngine';
import { carryPersonMessages, personMessageFile, readPersonMessages, recordPersonMessages } from '../personMessageLog';

// Which message of a thread is the brief is decided by its content, not by whether the log is empty: a conversation whose log
// holds only follow-up messages (a saved thread shortened without the rules) must still get its brief into the file.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-person-brief-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(root, 'state'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const CONSTITUTION = 'Repository rule: keep changes small.';
const BRIEF = `HEAD-BRIEF-1: Move the billing export. ${'Requirement text. '.repeat(2_000)} MIDDLE-BRIEF-2 ${'Requirement text. '.repeat(1_000)} TAIL-BRIEF-3.`;

describe('the brief of a thread whose log holds other messages', () => {
  it('records the brief in full and keeps the earlier message in the summary', async () => {
    await recordPersonMessages('s-brief', ['FU-EARLIER-9: Use the old export format.']);
    const thread: ChatMessage[] = [
      { role: 'system', content: 'System contract.' },
      { role: 'user', content: `${constitutionPrefix(CONSTITUTION)}${BRIEF}` },
      { role: 'assistant', content: 'Working.' },
      { role: 'user', content: 'FU-LATER-8: Also add tests.' },
    ];
    const { summary, file } = await carryPersonMessages(root, 's-brief', thread, CONSTITUTION);
    expect(await readFile(personMessageFile('s-brief'), 'utf8')).toContain('MIDDLE-BRIEF-2');
    expect(summary.join('\n')).toContain('FU-EARLIER-9');
    expect(summary.join('\n')).not.toContain('HEAD-BRIEF-1');
    expect(file).toContain('.agent/person-messages/');
    expect((await readFile(path.join(root, file), 'utf8')).split('MIDDLE-BRIEF-2').length - 1).toBe(1);
  });
});

it('does not say of an earlier message that it is the newest', async () => {
  const thread: ChatMessage[] = [
    { role: 'system', content: 'System contract.' },
    { role: 'user', content: 'Name a colour.' },
    { role: 'assistant', content: 'Blue.' },
    ...['Name a fruit.', 'Name a number.'].map((text) => ({ role: 'user' as const, content: `${text}${NEWEST_NOTE}` })),
  ];
  expect((await carryPersonMessages(root, 's-newest', thread)).summary).toEqual(['Name a fruit.', 'Name a number.']);
});

it('keeps two long tasks that open with the same words apart, and does not cut a follow-up', async () => {
  const opening = 'Follow the house template for this task. '.repeat(20);
  const first = `${opening}${'a'.repeat(300)} MIDDLE-ONE ${'b'.repeat(300)} end of the first`;
  const second = `${opening}${'c'.repeat(300)} MIDDLE-TWO ${'d'.repeat(300)} end of the second`;
  const followUp = 'Here is my note:\n--- FILE names stay as they are, please.';
  const user = (content: string) => ({ role: 'user' as const, content });
  await carryPersonMessages(root, 'template-session', [user(first)]);
  await carryPersonMessages(root, 'template-session', [user(second)]);
  await carryPersonMessages(root, 'template-session', [user(second), user(followUp)]);
  const kept = await readPersonMessages('template-session');
  expect(kept.filter((text) => text.includes('MIDDLE-ONE'))).toHaveLength(1);
  expect(kept.filter((text) => text.includes('MIDDLE-TWO'))).toHaveLength(1);
  expect(kept).toContain(followUp);
});
