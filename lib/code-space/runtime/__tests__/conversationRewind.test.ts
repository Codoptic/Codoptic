import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureSnapshot } from '../snapshots/shadowGit';
import { rewindConversation } from '../conversationRewind';
import { loadMission, updateMission } from '../missionStore';
import { readPersonMessages, recordPersonMessages } from '../personMessageLog';
import { keepSessionRecords } from '../sessionRecords';
import { loadSessionThread, saveSessionThread, threadDigest, type SessionThread } from '../sessionThreadStore';

// A conversation with two turns, each taken with a file snapshot on disk. Rewinding to the second turn puts its files back and
// cuts the conversation before that message, all from files on disk, so it also works after a restart of the server.
let root: string;
let state: string;
let savedState: string | undefined;
let savedThreads: string | undefined;
const SESSION = 'sess-rewind';

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-rewind-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'rewind-state-'));
  savedState = process.env.CODOPTIC_STATE_DIR;
  savedThreads = process.env.CODE_SPACE_SESSION_THREAD_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(state, 'threads');
  await writeFile(path.join(root, 'app.txt'), 'version one\n');
});

afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedState;
  if (savedThreads === undefined) delete process.env.CODE_SPACE_SESSION_THREAD_DIR; else process.env.CODE_SPACE_SESSION_THREAD_DIR = savedThreads;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

/** Two turns: the first run snapshots "version one", the second snapshots "version two" and then changes the file to "version three". */
async function twoTurns(options: { secondRunSnapshot?: boolean } = {}): Promise<void> {
  const first = 'Make the first change';
  const second = 'Make the second change';
  await captureSnapshot(root, { runId: 'run-1', label: first });
  await writeFile(path.join(root, 'app.txt'), 'version two\n');
  if (options.secondRunSnapshot !== false) await captureSnapshot(root, { runId: 'run-2', label: second });
  await writeFile(path.join(root, 'app.txt'), 'version three\n');
  await mkdir(path.join(root, 'notes'), { recursive: true });
  await writeFile(path.join(root, 'notes', 'later.txt'), 'made in turn two\n');
  const messages: SessionThread['messages'] = [
    { role: 'user', content: first },
    { role: 'assistant', content: 'Done with the first change.' },
    { role: 'user', content: second },
    { role: 'assistant', content: 'Done with the second change.' },
  ] as SessionThread['messages'];
  await saveSessionThread({
    sessionId: SESSION,
    root,
    messages,
    savedAt: Date.now(),
    turns: 2,
    userMessageCount: 2,
    turnMarks: [
      { ordinal: 1, index: 0, digest: threadDigest(first), runId: 'run-1' },
      { ordinal: 2, index: 2, digest: threadDigest(second), runId: 'run-2' },
    ],
  });
}

describe('rewinding a conversation to an earlier message', () => {
  it('puts the files back as they were before that message and cuts the conversation before it', async () => {
    await twoTurns();

    const outcome = await rewindConversation({ sessionId: SESSION, ordinal: 2, rootOf: async () => root });

    expect(outcome.ok).toBe(true);
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe('version two\n');
    const thread = await loadSessionThread(SESSION, root);
    expect(thread?.messages.map((message) => message.content)).toEqual(['Make the first change', 'Done with the first change.']);
    expect(thread?.turnMarks?.map((mark) => mark.ordinal)).toEqual([1]);
    expect(thread?.userMessageCount).toBe(1);
  });

  it('says plainly, and changes nothing, when the message has no file snapshot on disk', async () => {
    await twoTurns({ secondRunSnapshot: false });

    const outcome = await rewindConversation({ sessionId: SESSION, ordinal: 2, rootOf: async () => root });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/no file snapshot/);
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe('version three\n');
    expect((await loadSessionThread(SESSION, root))?.messages).toHaveLength(4);
  });

  it('says plainly, and changes nothing, for a message sent before rewinds were kept for it', async () => {
    await twoTurns();
    const thread = await loadSessionThread(SESSION, root);
    await saveSessionThread({ ...thread!, turnMarks: thread!.turnMarks!.map(({ runId: _drop, ...mark }) => mark) });

    const outcome = await rewindConversation({ sessionId: SESSION, ordinal: 2, rootOf: async () => root });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/cannot be put back|before rewinds/);
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe('version three\n');
  });

  it('refuses while another run is changing the project, and changes nothing', async () => {
    await twoTurns();
    const { acquireWorkspaceLock, releaseWorkspaceLock } = await import('../workspaceLock');
    acquireWorkspaceLock(root, 'run-busy');
    try {
      const outcome = await rewindConversation({ sessionId: SESSION, ordinal: 2, rootOf: async () => root });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.reason).toMatch(/another run/i);
      expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe('version three\n');
    } finally {
      releaseWorkspaceLock(root, 'run-busy');
    }
  });

  it('takes back what the conversation remembers outside its messages, and keeps what was spent', async () => {
    await twoTurns();
    await updateMission(root, SESSION, (mission) => { mission.goal = 'Make the first change'; });
    await recordPersonMessages(SESSION, ['Make the first change']);
    await keepSessionRecords(root, SESSION, 'run-2');
    await updateMission(root, SESSION, (mission) => { mission.directions.push('Make the second change'); mission.budget.tokensUsed = 500; });
    await recordPersonMessages(SESSION, ['Make the first change', 'Make the second change']);
    expect((await rewindConversation({ sessionId: SESSION, ordinal: 2, rootOf: async () => root })).ok).toBe(true);
    const mission = await loadMission(root, SESSION);
    expect(mission).toMatchObject({ goal: 'Make the first change', directions: [] });
    expect(mission!.budget.tokensUsed).toBe(500);
    expect(await readPersonMessages(SESSION)).toEqual(['Make the first change']);
  });
});
