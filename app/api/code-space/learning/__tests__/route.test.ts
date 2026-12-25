// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addProposal, readLearningStore } from '@/lib/code-space/runtime/learning/learningStore';
import { GET } from '../route';
import { POST } from '../decision/route';

// The learning list and the decision route. The decision route needs the approval cookie in the proxy; these tests check the handler.

let root: string;
let state: string;
const before = { state: process.env.CODOPTIC_STATE_DIR, trust: process.env.CODOPTIC_TRUST_FILE };

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-learning-route-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'learning-route-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODOPTIC_TRUST_FILE = path.join(state, 'trust.json');
});

afterEach(async () => {
  if (before.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before.state;
  if (before.trust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = before.trust;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

const decide = (body: unknown) => POST(new Request('http://localhost/api/code-space/learning/decision', { method: 'POST', body: JSON.stringify(body) }));

describe('learning routes', () => {
  it('lists the pending proposals and the approved lessons, without the rejected fingerprints', async () => {
    const proposal = await addProposal(root, { runId: 'run_r1', files: ['a.ts'], lessons: ['Keep the seed idempotent.'] });
    const response = await GET(new Request(`http://localhost/api/code-space/learning?rootPath=${encodeURIComponent(root)}`));
    const json = (await response.json()) as { proposals: Array<{ runId: string; items: Array<{ text: string }> }>; lessons: unknown[]; rejected?: unknown };
    expect(json.proposals[0]!.runId).toBe('run_r1');
    expect(json.proposals[0]!.items[0]!.text).toBe('Keep the seed idempotent.');
    expect(json.lessons).toEqual([]);
    expect(json.rejected).toBeUndefined();
    expect(proposal).not.toBeNull();
  });

  it('approves a lesson and stores it for later runs', async () => {
    const proposal = await addProposal(root, { runId: 'run_r2', files: [], lessons: ['Run the migration first.'] });
    const response = await decide({ op: 'decide', rootPath: root, proposalId: proposal!.id, itemId: proposal!.items[0]!.id, decision: 'approve' });
    expect(response.status).toBe(200);
    expect((await readLearningStore(root)).lessons.map((lesson) => lesson.text)).toEqual(['Run the migration first.']);
  });

  it('edits then approves a lesson with the text the person sent', async () => {
    const proposal = await addProposal(root, { runId: 'run_r3', files: [], lessons: ['Old wording.'] });
    const response = await decide({ op: 'decide', rootPath: root, proposalId: proposal!.id, itemId: proposal!.items[0]!.id, decision: 'approve', text: 'New wording.' });
    expect(response.status).toBe(200);
    expect((await readLearningStore(root)).lessons[0]!.text).toBe('New wording.');
  });

  it('rejects an item and does not store it', async () => {
    const proposal = await addProposal(root, { runId: 'run_r4', files: [], lessons: ['Not wanted.'] });
    const response = await decide({ op: 'decide', rootPath: root, proposalId: proposal!.id, itemId: proposal!.items[0]!.id, decision: 'reject' });
    expect(response.status).toBe(200);
    const stored = await readLearningStore(root);
    expect(stored.lessons).toEqual([]);
    expect(stored.rejected).toHaveLength(1);
  });

  it('answers 409 with a plain reason when the proposal is already decided', async () => {
    const response = await decide({ op: 'decide', rootPath: root, proposalId: 'prop_gone', itemId: 'item_gone', decision: 'approve' });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain('no longer waiting');
  });

  it('edits and deletes an approved lesson', async () => {
    const proposal = await addProposal(root, { runId: 'run_r5', files: [], lessons: ['Keep it.'] });
    await decide({ op: 'decide', rootPath: root, proposalId: proposal!.id, itemId: proposal!.items[0]!.id, decision: 'approve' });
    const lessonId = (await readLearningStore(root)).lessons[0]!.id;
    expect((await decide({ op: 'updateLesson', rootPath: root, lessonId, text: 'Keep it, edited.' })).status).toBe(200);
    expect((await readLearningStore(root)).lessons[0]!.text).toBe('Keep it, edited.');
    expect((await decide({ op: 'deleteLesson', rootPath: root, lessonId })).status).toBe(200);
    expect((await readLearningStore(root)).lessons).toEqual([]);
  });

  it('refuses a body that does not match the shape, without saying which field', async () => {
    const response = await decide({ op: 'decide', rootPath: root, proposalId: 'p' });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('Invalid request body');
  });

  it('refuses a project path outside what the path guard allows', async () => {
    const response = await decide({ op: 'deleteLesson', rootPath: '/etc', lessonId: 'lesson_x' });
    expect(response.status).toBe(400);
  });

  it('refuses an empty lesson edit', async () => {
    const response = await decide({ op: 'updateLesson', rootPath: root, lessonId: 'lesson_x', text: '' });
    expect(response.status).toBe(400);
  });
});
