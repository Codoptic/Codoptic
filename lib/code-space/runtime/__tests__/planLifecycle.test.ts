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
  // The thread belongs to a project folder and is stored under it (audit PL-4). The test setup points the
  // store at a shared folder; clear that so the thread lands in the project.
  let dir: string;
  let previous: string | undefined;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'plan-threads-'));
    previous = process.env.CODE_SPACE_PLAN_THREAD_DIR;
    delete process.env.CODE_SPACE_PLAN_THREAD_DIR;
  });
  afterEach(async () => {
    if (previous !== undefined) process.env.CODE_SPACE_PLAN_THREAD_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });

  const thread = (prompt: string) => ({ sessionId: 's1', prompt, messages: [{ role: 'user' as const, content: 'hi' }], savedAt: Date.now(), root: dir });

  it('returns a matching thread and keeps it until it is discarded (audit AU-6)', async () => {
    await savePausedPlanThread(thread('plan A'));
    expect((await readPausedPlanThread('s1', 'plan A', dir))?.prompt).toBe('plan A');
    expect((await readPausedPlanThread('s1', 'plan A', dir))?.prompt).toBe('plan A');
    await discardPausedPlanThread('s1', dir);
    expect(await readPausedPlanThread('s1', 'plan A', dir)).toBeNull();
  });

  it('does not destroy a thread when asked with a different prompt', async () => {
    await savePausedPlanThread(thread('plan A'));
    expect(await takePausedPlanThread('s1', 'plan B', dir)).toBeNull();
    expect((await takePausedPlanThread('s1', 'plan A', dir))?.prompt).toBe('plan A');
  });

  it('names the paused prompt without consuming the thread, so a typed answer can resume it', async () => {
    expect(await pausedPlanPrompt('s1', dir)).toBeNull();
    await savePausedPlanThread(thread('plan A'));
    expect(await pausedPlanPrompt('s1', dir)).toBe('plan A');
    expect((await takePausedPlanThread('s1', 'plan A', dir))?.prompt).toBe('plan A');
    expect(await pausedPlanPrompt('s1', dir)).toBeNull();
  });
});

describe('paused plan thread location (audit PL-4)', () => {
  it('stores the thread under the project, in an owner-only folder, and ignores the old cache location', async () => {
    const project = await mkdtemp(path.join(os.tmpdir(), 'plan-project-'));
    const previous = process.env.CODE_SPACE_PLAN_THREAD_DIR;
    delete process.env.CODE_SPACE_PLAN_THREAD_DIR;
    try {
      await savePausedPlanThread({ sessionId: 's9', prompt: 'plan Z', messages: [{ role: 'user', content: 'hi' }], savedAt: Date.now(), root: project });
      const { stat } = await import('node:fs/promises');
      const folder = path.join(project, '.agent', 'plan-threads');
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      expect((await stat(path.join(folder, 's9.json'))).mode & 0o777).toBe(0o600);
      expect((await stat(path.join(project, '.agent'))).mode & 0o700).not.toBe(0o000);
      // A thread saved for one project is not found from another project, even with the same session id.
      const other = await mkdtemp(path.join(os.tmpdir(), 'plan-other-'));
      expect(await readPausedPlanThread('s9', 'plan Z', other)).toBeNull();
      expect((await readPausedPlanThread('s9', 'plan Z', project))?.prompt).toBe('plan Z');
      await rm(other, { recursive: true, force: true });
    } finally {
      if (previous !== undefined) process.env.CODE_SPACE_PLAN_THREAD_DIR = previous;
      await rm(project, { recursive: true, force: true });
    }
  });

  it('refuses to save a thread that names no project', async () => {
    await expect(
      savePausedPlanThread({ sessionId: 's10', prompt: 'p', messages: [{ role: 'user', content: 'x' }], savedAt: Date.now() } as never),
    ).rejects.toThrow(/must name its project/);
  });
});
