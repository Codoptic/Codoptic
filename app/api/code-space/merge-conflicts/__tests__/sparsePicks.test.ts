/** A person who picks the second conflict before the first sends a list with an empty first slot. JSON writes that slot as null, and the route must take it as "not picked yet". */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST } from '../route';

let root: string;
let project: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'merge-picks-state-'));
  // This checkout: a git repository with no merge open, so the screen reads it without writing.
  project = process.cwd();
  process.env.CODOPTIC_STATE_DIR = root;
}, 60_000);
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const post = (request: unknown) =>
  POST(new Request('http://localhost/api/code-space/merge-conflicts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectRoot: project, target: { kind: 'folder' }, request }),
  }));

describe('merge conflict picks from the Mac screen', () => {
  it('accepts a list whose first conflict is not picked yet (sent as null)', async () => {
    const res = await post({ action: 'preview', path: 'a.txt', choices: [null, { pick: 'ours' }] });
    expect(res.status).not.toBe(400);
  });

  it('still refuses a pick it does not know', async () => {
    const res = await post({ action: 'preview', path: 'a.txt', choices: [{ pick: 'bogus' }] });
    expect(res.status).toBe(400);
  });
});
