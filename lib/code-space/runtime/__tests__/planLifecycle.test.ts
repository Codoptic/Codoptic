import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findOriginalPlanPrompt } from '../agentRuntime';
import { discardPausedPlanThread, pausedPlanPrompt, readPausedPlanThread, savePausedPlanThread, takePausedPlanThread } from '../planThreadStore';
import { parseClarifyingQuestion, validateClarifyingQuestions } from '../tools/planTools';

const user = (content: string) => ({ role: 'user' as const, content });
const assistant = (content: string) => ({ role: 'assistant' as const, content });

describe('findOriginalPlanPrompt (P3)', () => {
  it('plans the latest request, not the first one in the session', () => {
    const messages = [user('plan the auth rewrite'), assistant('plan...'), user('plan the billing export')];
    expect(findOriginalPlanPrompt(messages, 'fallback')).toBe('plan the billing export');
  });

  it('skips the answers message to find the request they answer', () => {
    const messages = [user('plan the billing export'), assistant('questions'), user('Plan clarification answers:\n1. CSV')];
    expect(findOriginalPlanPrompt(messages, 'fallback')).toBe('plan the billing export');
  });
});

describe('validateClarifyingQuestions (P6)', () => {
  const q = (question: string, options: string[]) =>
    parseClarifyingQuestion({ question, options: options.map((label) => ({ label })) }, 'id');

  it('accepts 1-4 well-formed questions', () => {
    expect(validateClarifyingQuestions([q('Which format?', ['CSV', 'JSON'])], 1)).toEqual([]);
  });

  it('reports every problem back instead of dropping questions silently', () => {
    const problems = validateClarifyingQuestions(
      [q('One?', ['only']), q('One?', ['a', 'b']), q('Dup opts?', ['x', 'X']), q('Many?', ['1', '2', '3', '4', '5'])],
      6,
    );
    expect(problems.join('\n')).toMatch(/at most 4 questions/);
    expect(problems.join('\n')).toMatch(/Question 1 needs at least 2 options/);
    expect(problems.join('\n')).toMatch(/Question 2 repeats/);
    expect(problems.join('\n')).toMatch(/Question 3 has duplicate options/);
    expect(problems.join('\n')).toMatch(/Question 4 has 5 options/);
  });

  it('rejects an empty batch', () => {
    expect(validateClarifyingQuestions([], 0)).toEqual(['"questions" is empty.']);
  });
});

describe('paused plan thread store (P5)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'plan-threads-'));
    process.env.CODE_SPACE_PLAN_THREAD_DIR = dir;
  });
  afterEach(async () => {
    delete process.env.CODE_SPACE_PLAN_THREAD_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  const thread = (prompt: string) => ({ sessionId: 's1', prompt, messages: [{ role: 'user' as const, content: 'hi' }], savedAt: Date.now() });

  it('returns a matching thread and keeps it until it is discarded (audit AU-6)', async () => {
    await savePausedPlanThread(thread('plan A'));
    expect((await readPausedPlanThread('s1', 'plan A'))?.prompt).toBe('plan A');
    expect((await readPausedPlanThread('s1', 'plan A'))?.prompt).toBe('plan A');
    await discardPausedPlanThread('s1');
    expect(await readPausedPlanThread('s1', 'plan A')).toBeNull();
  });

  it('does not destroy a thread when asked with a different prompt', async () => {
    await savePausedPlanThread(thread('plan A'));
    expect(await takePausedPlanThread('s1', 'plan B')).toBeNull();
    expect((await takePausedPlanThread('s1', 'plan A'))?.prompt).toBe('plan A');
  });

  it('names the paused prompt without consuming the thread, so a typed answer can resume it', async () => {
    expect(await pausedPlanPrompt('s1')).toBeNull();
    await savePausedPlanThread(thread('plan A'));
    expect(await pausedPlanPrompt('s1')).toBe('plan A');
    expect((await takePausedPlanThread('s1', 'plan A'))?.prompt).toBe('plan A');
    expect(await pausedPlanPrompt('s1')).toBeNull();
  });
});
