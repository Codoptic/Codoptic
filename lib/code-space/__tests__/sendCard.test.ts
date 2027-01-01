/** V5_E point 3: a Gmail send shows who it goes to, the subject and the whole message, each on its own, under a plain question. */
import { describe, expect, it } from 'vitest';
import { reduceToolApprovals } from '../toolApprovals';
import { plainQuestionFor } from '../approvalKinds';

const BODY = 'Hi Ann,\n\nInvoice 42 is due on Friday.\n\nPlease pay by bank transfer.\n\nThanks.';

describe('a Gmail send card', () => {
  const state = reduceToolApprovals([], {
    type: 'tool.approval.required',
    runId: 'r1',
    payload: {
      toolCallId: 'c1',
      tool: 'mcp__codoptic-google__gmail_send',
      reason: 'Send an email\nTo: ann@example.com\nSubject: Invoice 42\n\n' + BODY,
      input: { to: ['ann@example.com'], subject: 'Invoice 42', body: BODY },
    },
  });

  it('names the recipient as the target', () => {
    expect(state[0]?.target).toBe('To ann@example.com');
  });

  it('shows the subject and the whole message, with its line breaks kept', () => {
    expect(state[0]?.details).toEqual([
      { label: 'Subject', text: 'Invoice 42' },
      { label: 'Whole message', text: BODY },
    ]);
  });

  it('keeps the preview lines, so the reason is not one run-on line', () => {
    expect(state[0]?.reason.split('\n').length).toBeGreaterThan(3);
  });

  it('asks in plain words, not with the server and tool names', () => {
    expect(plainQuestionFor('mcp__codoptic-google__gmail_send')).toBe('Send this email from Gmail?');
    expect(plainQuestionFor('mcp__codoptic-google__gcal_delete')).toBe('Delete this calendar event?');
  });
});
