import { describe, expect, it } from 'vitest';
import { approvalFields, questionAsk } from '../phoneFields';
import { argumentsFingerprint } from '../fingerprint';
import type { NeedView, QuestionView } from '@/lib/remote/types';

const base = { id: 't1', kind: 'approval', runId: 'r1', project: 'p', task: 't', since: 1, message: {} as NeedView['message'], toolCallId: 't1' } as NeedView;
const call = { name: 'run_command', input: { command: 'npm test' }, runId: 'r1' };

describe('approvalFields', () => {
  it('offers Approve once and Decline for a plain request, with the fingerprint of the shown arguments', () => {
    expect(approvalFields(base, call)).toEqual({ decide: { toolCallId: 't1', fingerprint: argumentsFingerprint(call) }, risky: false });
  });

  it('marks a risky request so the list shows See details, while Decline stays one tap', () => {
    expect(approvalFields({ ...base, critical: true }, call)).toEqual({ decide: { toolCallId: 't1', fingerprint: argumentsFingerprint(call) }, risky: true });
  });

  it('offers nothing when the request is set up at the Mac, is yours, or is a tool-server question', () => {
    expect(approvalFields({ ...base, atMac: true }, call)).toEqual({});
    expect(approvalFields({ ...base, yours: true }, call)).toEqual({});
    expect(approvalFields({ ...base, form: { server: 's', message: 'm', fields: [] } }, call)).toEqual({});
  });

  it('offers nothing when the request is no longer waiting', () => {
    expect(approvalFields(base, null)).toEqual({});
  });
});

describe('questionAsk', () => {
  const question: QuestionView = { id: 'q1', question: 'Which folder?', several: false, options: [{ label: 'src' }, { label: 'lib', recommended: true }] };

  it('lists the options and the question of a run with one question', () => {
    expect(questionAsk({ ...base, kind: 'question', questionId: 'q1', questions: [question] })).toEqual({ runId: 'r1', questionId: 'q1', question: 'Which folder?', several: false, options: ['src', 'lib'] });
  });

  it('is left out for several questions, or without options and text, which open in full', () => {
    expect(questionAsk({ ...base, kind: 'question', questions: [question, { ...question, id: 'q2' }] })).toBeUndefined();
    expect(questionAsk({ ...base, kind: 'question', questions: undefined })).toBeUndefined();
  });
});
