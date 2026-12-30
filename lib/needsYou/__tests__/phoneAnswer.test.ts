import { describe, expect, it, vi } from 'vitest';
import { answerApprovalFromPhone, type ApprovalDeps } from '../phoneAnswer';
import { argumentsFingerprint } from '../fingerprint';
import type { NeedView } from '@/lib/remote/types';

const call = { name: 'run_command', input: { command: 'npm test' } };
const fingerprint = argumentsFingerprint(call);
const need = (over: Partial<NeedView> = {}): NeedView => ({ id: 't1', kind: 'approval', runId: 'r1', project: 'Codoptic', task: 'Fix', since: 1, message: { headline: 'Run npm test', project: 'Codoptic', task: 'Fix', choices: [] } as unknown as NeedView['message'], toolCallId: 't1', ...over });

function deps(over: Partial<ApprovalDeps> = {}) {
  const settle = vi.fn(async () => ({ status: 200, body: { approved: true } }));
  const base: ApprovalDeps = { parked: () => call as never, needs: async () => [need()], settle: settle as never, ...over };
  return { settle, deps: base };
}

describe('fingerprint', () => {
  it('is the same whatever order the keys were written in, and changes when the arguments change', () => {
    expect(argumentsFingerprint({ name: 'x', input: { a: 1, b: 2 } })).toBe(argumentsFingerprint({ name: 'x', input: { b: 2, a: 1 } }));
    expect(argumentsFingerprint({ name: 'x', input: { a: 1 } })).not.toBe(argumentsFingerprint({ name: 'x', input: { a: 2 } }));
    expect(argumentsFingerprint({ name: 'x', input: {} })).not.toBe(argumentsFingerprint({ name: 'y', input: {} }));
  });

  it('is not the arguments themselves, so a secret in a command does not show in the list', () => {
    expect(argumentsFingerprint({ name: 'run_command', input: { command: 'curl -H token=sk-SECRET' } })).not.toContain('SECRET');
  });
});

describe('answerApprovalFromPhone', () => {
  it('approves once, with scope once and nothing standing', async () => {
    const { settle, deps: d } = deps();
    const result = await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d);
    expect(result).toMatchObject({ ok: true, said: 'Approved' });
    expect(settle).toHaveBeenCalledWith('t1', { decision: 'approved', scope: 'once' });
  });

  it('declines a waiting request, including a risky one, in one step', async () => {
    const { settle, deps: d } = deps({ needs: async () => [need({ critical: true })] });
    const result = await answerApprovalFromPhone({ toolCallId: 't1', decision: 'decline', fingerprint }, d);
    expect(result).toMatchObject({ ok: true, said: 'Declined' });
    expect(settle).toHaveBeenCalledWith('t1', { decision: 'rejected' });
  });

  it('never approves a risky request from the list: it needs its full details first, and nothing runs', async () => {
    const { settle, deps: d } = deps({ needs: async () => [need({ critical: true })] });
    const result = await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d);
    expect(result).toMatchObject({ ok: false, code: 'risky', status: 403 });
    expect(settle).not.toHaveBeenCalled();
  });

  it('refuses an approval for a Mac-only setup or a request that is yours', async () => {
    for (const over of [{ atMac: true }, { yours: true }]) {
      const { settle, deps: d } = deps({ needs: async () => [need(over)] });
      expect(await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d)).toMatchObject({ code: 'risky' });
      expect(settle).not.toHaveBeenCalled();
    }
  });

  it('refuses when the arguments changed since they were shown: nothing runs and the phone is told', async () => {
    const { settle, deps: d } = deps();
    const result = await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint: argumentsFingerprint({ name: 'run_command', input: { command: 'rm -rf x' } }) }, d);
    expect(result).toMatchObject({ ok: false, code: 'changed', status: 409 });
    expect(result.said).toMatch(/nothing ran/i);
    expect(settle).not.toHaveBeenCalled();
  });

  it('says already answered on your Mac when the request is no longer waiting, and runs nothing', async () => {
    const { settle, deps: d } = deps({ parked: () => null });
    expect(await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d)).toMatchObject({ ok: false, code: 'answered', said: 'Already answered on your Mac.' });
    expect(settle).not.toHaveBeenCalled();
  });

  it('says it is gone when it is waiting but no longer in the list', async () => {
    const { settle, deps: d } = deps({ needs: async () => [] });
    expect(await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d)).toMatchObject({ code: 'gone', status: 409 });
    expect(settle).not.toHaveBeenCalled();
  });

  it('lets one answer win when two arrive at once: the second is told it was already answered', async () => {
    const settle = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: { approved: true } })
      .mockResolvedValueOnce({ status: 409, body: { error: 'This approval was already answered.' } });
    const d = deps({ settle: settle as never }).deps;
    const [first, second] = await Promise.all([
      answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d),
      answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d),
    ]);
    expect(first).toMatchObject({ ok: true, said: 'Approved' });
    expect(second).toMatchObject({ ok: false, code: 'answered', said: 'Already answered on your Mac.' });
  });

  it('reports a failed answer as a failure and keeps the request for another try', async () => {
    const { deps: d } = deps({ settle: (async () => ({ status: 500, body: {} })) as never });
    expect(await answerApprovalFromPhone({ toolCallId: 't1', decision: 'approve', fingerprint }, d)).toMatchObject({ ok: false, code: 'failed' });
  });
});
