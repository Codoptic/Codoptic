import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  settle: vi.fn(async (_id: string, _answer: unknown) => ({ status: 200, body: { approved: true } })),
  parked: null as null | { name: string; input: unknown; runId: string },
  needs: [] as Array<Record<string, unknown>>,
  act: vi.fn(async (_action: unknown, _confirmed: unknown) => ({ ok: true, said: 'Answered.' }) as Record<string, unknown>),
}));
vi.mock('@/lib/code-space/runtime/answerToolCall', () => ({ answerToolCall: m.settle }));
vi.mock('@/lib/code-space/runtime/pendingToolApproval', () => ({ getParkedToolCall: () => m.parked ?? undefined }));
vi.mock('@/lib/remote/inbox', () => ({ home: async () => ({ needs: m.needs }) }));
vi.mock('@/lib/remote/actions', () => ({ once: async (_key: string, run: () => Promise<unknown>) => run(), act: m.act }));

import { POST } from '../route';
import { gateValue } from '@/lib/remote/gate';
import { argumentsFingerprint } from '@/lib/needsYou/fingerprint';

const COMMAND = { name: 'run_command', input: { command: 'npm test' } };
const SHOWN = argumentsFingerprint(COMMAND);
const approval = (over: Record<string, unknown> = {}) => ({ id: 'approval:t1', kind: 'approval', toolCallId: 't1', runId: 'r1', project: 'p', task: 't', since: 1, message: { headline: 'Run npm test' }, ...over });

function call(body: unknown, { paired = true }: { paired?: boolean } = {}) {
  return POST(new Request('http://gateway/api/phone/needs/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(paired ? { 'x-codoptic-phone-gate': gateValue(), 'x-codoptic-phone': 'phone-1' } : {}) },
    body: JSON.stringify(body),
  }));
}

describe('POST /api/phone/needs/answer', () => {
  beforeEach(() => {
    m.settle.mockClear();
    m.act.mockClear();
    m.parked = { ...COMMAND, runId: 'r1' };
    m.needs = [approval()];
  });

  it('refuses a caller that is not the paired phone, and runs nothing', async () => {
    const res = await call({ requestId: 'request-1', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN }, { paired: false });
    expect(res.status).toBe(403);
    expect(m.settle).not.toHaveBeenCalled();
  });

  it('refuses any standing permission the request asks for, even when it names the approval correctly', async () => {
    for (const extra of [{ scope: 'always' }, { keep: 'always' }, { keep: 'run' }, { site: true }, { rule: 'npm *' }, { values: { a: 1 } }]) {
      const res = await call({ requestId: 'request-2', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(m.settle).not.toHaveBeenCalled();
  });

  it('approves once, for this one step only', async () => {
    const res = await call({ requestId: 'request-3', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, said: 'Approved' });
    expect(m.settle).toHaveBeenCalledTimes(1);
    expect(m.settle).toHaveBeenCalledWith('t1', { decision: 'approved', scope: 'once' });
  });

  it('runs nothing when the arguments changed since they were shown', async () => {
    m.parked = { name: 'run_command', input: { command: 'rm -rf /tmp/x' }, runId: 'r1' };
    const res = await call({ requestId: 'request-4', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, code: 'changed' });
    expect(m.settle).not.toHaveBeenCalled();
  });

  it('never approves a risky request from the list, and still declines it in one tap', async () => {
    m.needs = [approval({ critical: true })];
    const approve = await call({ requestId: 'request-5', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN });
    expect(approve.status).toBe(403);
    expect(m.settle).not.toHaveBeenCalled();
    const decline = await call({ requestId: 'request-6', id: 'approval:t1', decision: 'decline', fingerprint: SHOWN });
    expect(decline.status).toBe(200);
    expect(m.settle).toHaveBeenCalledWith('t1', { decision: 'rejected' });
  });

  it('lets one answer win: the second is told it was already answered on the Mac', async () => {
    const first = await call({ requestId: 'request-7', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN });
    expect(first.status).toBe(200);
    m.parked = null;
    const second = await call({ requestId: 'request-8', id: 'approval:t1', decision: 'approve', fingerprint: SHOWN });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, code: 'answered', said: 'Already answered on your Mac.' });
    expect(m.settle).toHaveBeenCalledTimes(1);
  });

  it('answers a question with a pick or a typed answer through the conversation answer path', async () => {
    m.needs = [{ id: 'question:r1', kind: 'question', runId: 'r1', questionId: 'q1', message: { headline: 'Which folder?' } }];
    const res = await call({ requestId: 'request-9', id: 'question:r1', runId: 'r1', questionId: 'q1', picks: ['src'], text: '' });
    expect(res.status).toBe(200);
    expect(m.act).toHaveBeenCalledWith(expect.objectContaining({ do: 'answer', runId: 'r1', questionId: 'q1', picks: ['src'] }), null);
    expect(m.act.mock.calls[0]![0]).not.toHaveProperty('text', '');
  });

  it('refuses a question whose id does not name its run', async () => {
    const res = await call({ requestId: 'request-10', id: 'question:other', runId: 'r1', questionId: 'q1', picks: ['src'] });
    expect(res.status).toBe(400);
    expect(m.act).not.toHaveBeenCalled();
  });
});
