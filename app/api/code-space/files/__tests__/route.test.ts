import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '../route';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-files-route-'));
  await mkdir(path.join(root, '.git'));
  await writeFile(path.join(root, '.git', 'config'), 'original');
  await writeFile(path.join(root, 'a.txt'), 'one');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const send = (body: object) => POST(new Request('http://127.0.0.1/api/code-space/files', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rootPath: root, ...body }) }));
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

describe('saving files from the editor', () => {
  it('refuses .git by name, by capitals and through a link inside the project', async () => {
    await symlink(path.join(root, '.git'), path.join(root, 'tools'));
    for (const target of ['.git/config', '.GIT/config', 'tools/config', 'tools/hooks/pre-commit']) {
      const response = await send({ action: 'write', path: target, content: 'x', expectedHash: hash('original') });
      expect([target, response.status]).toEqual([target, 403]);
    }
    expect((await send({ action: 'rename', path: 'a.txt', nextPath: 'tools/hook' })).status).toBe(403);
    expect(await readFile(path.join(root, '.git', 'config'), 'utf8')).toBe('original');
  });

  it('lets one of two saves sent together through and tells the other of the conflict', async () => {
    const [first, second] = await Promise.all(['two', 'three'].map((content) => send({ action: 'write', path: 'a.txt', content, expectedHash: hash('one') })));
    // Which of the two is first is up to the disk. The one told "saved" must be the one in the file.
    expect([first!.status, second!.status].sort()).toEqual([200, 409]);
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe(first!.status === 200 ? 'two' : 'three');
  });

  it('answers a path with a NUL byte plainly', async () => {
    expect((await send({ action: 'read', path: 'a\0.txt' })).status).toBe(400);
  });
});
