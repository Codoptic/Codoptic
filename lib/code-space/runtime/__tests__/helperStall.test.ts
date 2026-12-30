import { expect, it } from 'vitest';
import { isStalled, newActivity, trackActivity } from '../helperStall';

const MIN = 60_000;

it('is stalled only when nothing runs, nothing waits, and no output came for the set time', () => {
  const act = newActivity(0);
  expect(isStalled(act, 9 * MIN, 10 * MIN)).toBe(false);
  expect(isStalled(act, 10 * MIN, 10 * MIN)).toBe(true);
});

it('is not stuck while a tool or a command runs, however long', () => {
  const act = newActivity(0);
  trackActivity(act, { type: 'tool_start', toolCallId: 'c1' }, 0);
  expect(isStalled(act, 60 * MIN, 10 * MIN)).toBe(false);
  trackActivity(act, { type: 'tool_result', toolCallId: 'c1' }, 61 * MIN);
  expect(isStalled(act, 62 * MIN, 10 * MIN)).toBe(false);
  expect(isStalled(act, 71 * MIN, 10 * MIN)).toBe(true);
});

it('is not stuck while it waits for an approval or a slot', () => {
  const act = newActivity(0);
  trackActivity(act, { type: 'tool.approval.required', toolCallId: 'c2' }, 0);
  expect(isStalled(act, 60 * MIN, 10 * MIN)).toBe(false);
  trackActivity(act, { type: 'tool_start', toolCallId: 'c2' }, 61 * MIN);
  trackActivity(act, { type: 'tool_result', toolCallId: 'c2' }, 62 * MIN);
  expect(isStalled(act, 73 * MIN, 10 * MIN)).toBe(true);
});

it('counts model text as activity', () => {
  const act = newActivity(0);
  trackActivity(act, { type: 'text_delta' }, 8 * MIN);
  expect(isStalled(act, 10 * MIN, 10 * MIN)).toBe(false);
});

it('is not stuck while it waits out a provider that cannot answer', () => {
  const act = newActivity(0);
  trackActivity(act, { type: 'turn.retried', waitMs: 30 * MIN }, 5 * MIN);
  expect(isStalled(act, 44 * MIN, 10 * MIN)).toBe(false);
  expect(isStalled(act, 45 * MIN, 10 * MIN)).toBe(true);
});
