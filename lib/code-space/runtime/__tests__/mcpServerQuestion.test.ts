import { describe, expect, it } from 'vitest';
import { askServerQuestion, checkAnswer, fieldsOf, type QuestionDeps } from '../mcp/serverQuestion';

// G: a server's form question is asked of the person like any other question: named server, fields by type, Decline always.
// Password-like fields are refused with the setting to use instead. The answer is checked against the schema.

const schema = {
  type: 'object',
  properties: {
    folder: { type: 'string', title: 'Folder', maxLength: 50 },
    retries: { type: 'integer', minimum: 0, maximum: 5 },
    confirm: { type: 'boolean', title: 'Confirm' },
    mode: { type: 'string', enum: ['fast', 'safe'], title: 'Mode' },
  },
  required: ['folder'],
};

describe('fields of a server question', () => {
  it('reads text, number, yes/no and choice fields', () => {
    const out = fieldsOf(schema);
    expect('fields' in out && out.fields.map((field) => field.kind)).toEqual(['text', 'number', 'yesno', 'choice']);
    expect('fields' in out && out.fields[0]).toMatchObject({ name: 'folder', required: true });
  });

  it('refuses a password, token or key field by name, with the setting to use', () => {
    const out = fieldsOf({ type: 'object', properties: { api_key: { type: 'string' } } });
    expect('refused' in out && out.refused).toMatch(/tool server settings/);
  });

  it('a passenger is not a password, and db_password is one', () => {
    expect('fields' in fieldsOf({ properties: { passengers: { type: 'integer' }, bypass_cache: { type: 'boolean' } } })).toBe(true);
    expect('refused' in fieldsOf({ properties: { db_password: { type: 'string' } } })).toBe(true);
    expect('refused' in fieldsOf({ properties: { pass: { type: 'string' } } })).toBe(true);
  });

  it('refuses a form with more fields than a question can show, and never drops some of them', () => {
    const properties = Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`f${index}`, { type: 'string' }]));
    expect(fieldsOf({ properties })).toMatchObject({ refused: expect.stringContaining('13 fields') });
  });

  it('refuses an object or array field it cannot show', () => {
    const out = fieldsOf({ type: 'object', properties: { nested: { type: 'object' } } });
    expect('refused' in out).toBe(true);
  });
});

describe('checking an answer', () => {
  const parsed = fieldsOf(schema) as { fields: Parameters<typeof checkAnswer>[0] };
  it('accepts an answer that matches, and drops fields it does not know', () => {
    expect(checkAnswer(parsed.fields, { folder: 'docs', retries: 2, confirm: true, mode: 'safe', extra: 'x' })).toEqual({
      ok: true,
      content: { folder: 'docs', retries: 2, confirm: true, mode: 'safe' },
    });
  });

  it('refuses a missing required field, a wrong type, a value out of range and an unknown choice', () => {
    expect(checkAnswer(parsed.fields, { retries: 1 })).toMatchObject({ ok: false });
    expect(checkAnswer(parsed.fields, { folder: 'x', retries: 'two' })).toMatchObject({ ok: false });
    expect(checkAnswer(parsed.fields, { folder: 'x', retries: 9 })).toMatchObject({ ok: false });
    expect(checkAnswer(parsed.fields, { folder: 'x', mode: 'reckless' })).toMatchObject({ ok: false });
  });
});

function fakeDeps(outcome: 'approved' | 'rejected' | 'timeout', answer?: Record<string, unknown>) {
  const parked: unknown[] = [];
  const deps: QuestionDeps = {
    park: (call) => {
      parked.push(call);
      return true;
    },
    wait: async () => outcome,
    takeAnswer: () => answer ?? null,
  };
  return { deps, parked };
}

describe('asking the person', () => {
  it('a decline is a decline; the server is named on the question card', async () => {
    const { deps, parked } = fakeDeps('rejected');
    const result = await askServerQuestion({ server: 'docs', message: 'Which folder?', schema, runId: 'r1', toolCallId: 'q1' }, deps);
    expect(result).toEqual({ action: 'decline' });
    expect(parked[0]).toMatchObject({ name: 'mcp_question:docs', runId: 'r1' });
  });

  it('an accepted answer is returned as the server\'s content, checked', async () => {
    const { deps } = fakeDeps('approved', { folder: 'docs', retries: 1 });
    expect(await askServerQuestion({ server: 'docs', message: 'Which folder?', schema, runId: 'r1', toolCallId: 'q2' }, deps)).toEqual({
      action: 'accept',
      content: { folder: 'docs', retries: 1 },
    });
  });

  it('a question nobody answers in time is declined, as other questions are', async () => {
    const { deps } = fakeDeps('timeout');
    expect(await askServerQuestion({ server: 'docs', message: 'Which folder?', schema, runId: 'r1', toolCallId: 'q3' }, deps)).toEqual({ action: 'decline' });
  });

  it('a password question is refused without being parked at all', async () => {
    const { deps, parked } = fakeDeps('approved');
    const result = await askServerQuestion({ server: 'docs', message: 'Log in', schema: { type: 'object', properties: { password: { type: 'string' } } }, runId: 'r1', toolCallId: 'q4' }, deps);
    expect(result).toMatchObject({ action: 'decline' });
    expect(parked).toEqual([]);
  });
});

import { parkToolCall, getParkedToolCall, releaseApprovalDecision } from '../pendingToolApproval';
import { recordQuestionAnswer, takeRecordedAnswer } from '../mcp/serverQuestion';

function schemaFields(): unknown[] {
  const out = fieldsOf(schema);
  return 'fields' in out ? out.fields : [];
}

describe('the answer the person gives', () => {
  it('a valid answer is kept for the waiting call, and taken once', () => {
    parkToolCall({ toolCallId: 'qa1', runId: 'r9', name: 'mcp_question:docs', input: { fields: schemaFields() }, createdAt: Date.now() });
    const parked = getParkedToolCall('qa1');
    expect(parked).toBeDefined();
    const checked = recordQuestionAnswer(parked!, { folder: 'notes' });
    expect(checked.ok).toBe(true);
    expect(takeRecordedAnswer('qa1')).toEqual({ folder: 'notes' });
    expect(takeRecordedAnswer('qa1')).toBeNull();
    releaseApprovalDecision('qa1');
  });

  it('a wrong answer is refused, and nothing is kept', () => {
    parkToolCall({ toolCallId: 'qa2', runId: 'r9', name: 'mcp_question:docs', input: { fields: schemaFields() }, createdAt: Date.now() });
    const parked = getParkedToolCall('qa2');
    const checked = recordQuestionAnswer(parked!, { retries: 99 });
    expect(checked.ok).toBe(false);
    expect(takeRecordedAnswer('qa2')).toBeNull();
    releaseApprovalDecision('qa2');
  });
});

import { answerToolCall } from '../answerToolCall';
import { isCritical } from '@/lib/remote/critical';

describe('answering from elsewhere', () => {
  it('an approval without values (an email reply, Full Access turned on) answers nothing: the question goes on waiting', async () => {
    parkToolCall({ toolCallId: 'qa3', runId: 'r9', name: 'mcp_question:docs', input: { message: 'Which?', fields: [{ name: 'note', title: 'Note', kind: 'text', required: false, maxLength: 50 }] }, createdAt: Date.now() });
    const answer = await answerToolCall('qa3', { decision: 'approved', scope: 'once' });
    expect(answer.status).toBe(400);
    expect(String(answer.body.error)).toMatch(/Answer it in Codoptic/);
    expect(getParkedToolCall('qa3')).toBeDefined();
    expect(takeRecordedAnswer('qa3')).toBeNull();
  });

  it('needs no passkey on the phone: it grants nothing', () => {
    expect(isCritical({ name: 'mcp_question:docs', input: {} }, '/tmp')).toBe(false);
  });
});
