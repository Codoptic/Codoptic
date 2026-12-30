import { describe, expect, it } from 'vitest';
import { ANSWER_TOKEN_MS, issueAnswerToken, redeemAnswerToken } from '../answerTokens';
import { answerFromNotification } from '../answerFromNotification';
import { answerActions } from '../answerActions';

const grant = { toolCallId: 'call-1', runId: 'run-1', choice: 'approve' as const };

describe('answer tokens for notification buttons', () => {
  it('redeems once, to the one approval it was made for', () => {
    const token = issueAnswerToken(grant, 1_000);
    expect(redeemAnswerToken(token, 2_000)).toEqual({ ...grant, expiresAt: 1_000 + ANSWER_TOKEN_MS });
    expect(redeemAnswerToken(token, 2_001)).toBeNull();
  });

  it('expires after a few minutes', () => {
    const token = issueAnswerToken(grant, 1_000);
    expect(redeemAnswerToken(token, 1_000 + ANSWER_TOKEN_MS + 1)).toBeNull();
  });

  it('does not accept a made-up token', () => {
    issueAnswerToken(grant, 1_000);
    expect(redeemAnswerToken('not-a-token', 1_500)).toBeNull();
    expect(redeemAnswerToken('', 1_500)).toBeNull();
  });

  it('gives every token a different value', () => {
    expect(issueAnswerToken(grant, 1)).not.toBe(issueAnswerToken(grant, 1));
  });
});

describe('answers from a notification button', () => {
  const approveCall = async (toolCallId: string, choice: 'approve' | 'decline') => (toolCallId === 'call-1' && choice === 'approve' ? { status: 200 } : { status: 409 });

  it('approves the approval the button was made for, and says so', async () => {
    const token = issueAnswerToken(grant, Date.now());
    const received: string[] = [];
    const out = await answerFromNotification(token, async (toolCallId, choice) => { received.push(`${toolCallId}:${choice}`); return approveCall(toolCallId, choice); });
    expect(received).toEqual(['call-1:approve']);
    expect(out).toEqual({ status: 200, said: 'Approved on your Mac.' });
  });

  it('says it was already answered elsewhere, and changes nothing more', async () => {
    const token = issueAnswerToken({ ...grant, choice: 'decline' }, Date.now());
    const out = await answerFromNotification(token, async () => ({ status: 409 }));
    expect(out.said).toBe('Already answered elsewhere, so nothing was changed.');
  });

  it('refuses a button used a second time, with words and a way on', async () => {
    const token = issueAnswerToken(grant, Date.now());
    await answerFromNotification(token, async () => ({ status: 200 }));
    const again = await answerFromNotification(token, async () => ({ status: 200 }));
    expect(again.status).toBe(410);
    expect(again.said).toContain('Open Codoptic');
  });
});

describe('the buttons put on a notification', () => {
  it('has no buttons when the approval must be answered in the app', () => {
    expect(answerActions({ toolCallId: 'c', runId: 'r' }, false)).toEqual([]);
  });

  it('has Approve and Decline, each with its own short-lived token', () => {
    const actions = answerActions({ toolCallId: 'c', runId: 'r' }, true, Date.now());
    expect(actions.map((item) => [item.action, item.title])).toEqual([['approve', 'Approve'], ['decline', 'Decline']]);
    expect(new Set(actions.map((item) => item.token)).size).toBe(2);
  });
});
