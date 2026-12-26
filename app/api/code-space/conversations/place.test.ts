import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asListed, moveConversations } from '@/lib/code-space/runtime/conversationList';
import { listRunRecords, RunRecorder } from '@/lib/code-space/runtime/runIndex';
import { loadSessionThread, saveSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { POST } from './route';

let home: string;
let from: string;
let to: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.homedir(), '.codoptic-place-test-'));
  [from, to] = ['one', 'two'].map((name) => path.join(home, name)) as [string, string];
  mkdirSync(from);
  mkdirSync(to);
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(home, 'state'));
  vi.stubEnv('CODE_SPACE_SESSION_THREAD_DIR', path.join(home, 'threads'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
const place = (root: string) => POST(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ action: 'place', sessionId: 's', root }) }));
const roots = async () => (await asListed(await listRunRecords(() => true))).map((run) => run.projectRoot);

it('moves a conversation and the memory of it, and says so to the agent', async () => {
  await new RunRecorder({ runId: 'r', sessionId: 's', projectRoot: from, projectName: 'one', mode: 'code', request: 'x' }).close(true);
  await saveSessionThread({ sessionId: 's', root: from, messages: [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }], savedAt: Date.now(), turns: 1, pendingChanges: [{ path: 'a', beforeContent: '', existedBefore: false }] });
  expect((await place(to)).status).toBe(200);
  expect(await roots()).toEqual([to]);
  expect(await loadSessionThread('s', from)).toBeNull();
  const thread = await loadSessionThread('s', to);
  expect(thread?.messages.at(-1)?.content).toContain(`from here on it works in ${to}`);
  expect(thread?.pendingChanges).toBeUndefined();
  await moveConversations(to, path.join(home, 'renamed'));
  expect(await roots()).toEqual([path.join(home, 'renamed')]);
});

it('refuses while its run is unfinished, and a folder that is not there', async () => {
  const run = new RunRecorder({ runId: 'r', sessionId: 's', projectRoot: from, projectName: 'one', mode: 'code', request: 'x' });
  await run.close(true);
  expect((await place(path.join(home, 'missing'))).status).toBe(404);
  const runs = path.join(home, 'state', '_runs');
  const file = path.join(runs, readdirSync(runs).find((name) => name.endsWith('.json'))!);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), state: 'asleep' }));
  expect((await place(to)).status).toBe(409);
  expect(await roots()).toEqual([from]);
});
