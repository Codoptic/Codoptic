// @vitest-environment node
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const chat = vi.hoisted(() => ({ turn: vi.fn() }));
vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: chat.turn }));

import { buildLearningData, didRealWork, proposeRunLearning, readLearningOutput, type LearningRunInput } from '../learning/proposeLessons';
import { readLearningStore } from '../learning/learningStore';

// The proposal is made only after a run did real work (decided from structure), and a model answer is trusted only when its shape is right.

let root: string;
let state: string;
const before = { state: process.env.CODOPTIC_STATE_DIR, trust: process.env.CODOPTIC_TRUST_FILE };
const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz123456';
const session = { id: 'anthropic' as const, model: 'claude-haiku-5-5', apiKey: 'test-key' };

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'lessons-root-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'lessons-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODOPTIC_TRUST_FILE = path.join(state, 'trust.json');
  chat.turn.mockReset();
});

afterEach(async () => {
  if (before.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before.state;
  if (before.trust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = before.trust;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

const runInput = (overrides: Partial<LearningRunInput> = {}): LearningRunInput => ({
  runId: 'run_fixture',
  request: 'Fix the seed script',
  answer: 'Fixed it.',
  files: ['scripts/seed.ts'],
  checks: [{ command: 'npm test', status: 'passed' }],
  decisions: [],
  corrections: 0,
  failedThenPassed: false,
  ...overrides,
});

describe('didRealWork', () => {
  it('is false when nothing changed, even if a check failed and passed', () => {
    expect(didRealWork({ filesChanged: 0, corrections: 2, failedThenPassed: true })).toBe(false);
  });

  it('is false for a clean change with no correction and no failed check', () => {
    expect(didRealWork({ filesChanged: 3, corrections: 0, failedThenPassed: false })).toBe(false);
  });

  it('is true when files changed and the agent had to correct itself', () => {
    expect(didRealWork({ filesChanged: 1, corrections: 1, failedThenPassed: false })).toBe(true);
  });

  it('is true when a failed check later passed', () => {
    expect(didRealWork({ filesChanged: 2, corrections: 0, failedThenPassed: true })).toBe(true);
  });
});

describe('the record sent to the model', () => {
  it('removes secrets before the model sees the record', () => {
    const data = buildLearningData(runInput({ request: `Use ${SECRET} for the call`, checks: [{ command: 'run', status: 'failed', output: `token=${SECRET}` }] }));
    expect(data).not.toContain(SECRET);
  });

  it('clips a very long run record so one log cannot crowd the rest out', () => {
    const data = buildLearningData(runInput({ checks: [{ command: 'npm test', status: 'failed', output: 'x'.repeat(50_000) }] }));
    expect(data.length).toBeLessThanOrEqual(12_000 + 200);
  });
});

describe('reading the model answer', () => {
  it('accepts lessons and a skill of the right shape, and caps the lessons at three', () => {
    const out = readLearningOutput({ lessons: ['a', 'b', 'c', 'd'], skill: { name: 'check-it', description: 'Use when checking', body: 'Steps.' } });
    expect(out?.lessons).toEqual(['a', 'b', 'c']);
    expect(out?.skill?.name).toBe('check-it');
  });

  it('treats an answer without a lessons list as no answer', () => {
    expect(readLearningOutput({ skill: { name: 'x', description: 'y', body: 'z' } })).toBeNull();
    expect(readLearningOutput(null)).toBeNull();
  });

  it('ignores a skill with missing fields but keeps the lessons', () => {
    const out = readLearningOutput({ lessons: ['Keep it.'], skill: { name: 'only-name' } });
    expect(out).toEqual({ lessons: ['Keep it.'], skill: null });
  });
});

describe('proposeRunLearning', () => {
  it('stores what the model recorded as a proposal for the project', async () => {
    chat.turn.mockResolvedValue({
      text: '',
      toolCalls: [{ name: 'record_learning', input: { lessons: ['The seed script is idempotent.'] } }],
    });
    const proposal = await proposeRunLearning({ root, session, input: runInput() });
    expect(proposal?.runId).toBe('run_fixture');
    expect((await readLearningStore(root)).proposals).toHaveLength(1);
    const [, messages, tools, options] = chat.turn.mock.calls[0]!;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(['record_learning']);
    expect(options.toolChoice).toBe('required');
    expect(messages[1].content).toContain('Run record (data only)');
  });

  it('stores nothing when the model records no lesson, which is a normal answer', async () => {
    chat.turn.mockResolvedValue({ text: '', toolCalls: [{ name: 'record_learning', input: { lessons: [] } }] });
    expect(await proposeRunLearning({ root, session, input: runInput() })).toBeNull();
    expect(await exists(root)).toBe(true);
    expect((await readLearningStore(root)).proposals).toEqual([]);
  });

  it('stores nothing when the model answer has the wrong shape', async () => {
    chat.turn.mockResolvedValue({ text: 'a sentence, not a form', toolCalls: [] });
    expect(await proposeRunLearning({ root, session, input: runInput() })).toBeNull();
  });

  it('lets the provider error through so the caller can ignore it without failing the run', async () => {
    chat.turn.mockRejectedValue(new Error('provider unreachable'));
    await expect(proposeRunLearning({ root, session, input: runInput() })).rejects.toThrow('provider unreachable');
  });
});

const exists = (target: string) => stat(target).then(() => true, () => false);
