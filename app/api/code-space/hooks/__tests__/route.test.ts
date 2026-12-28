// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '../route';

let repo: string;
beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-route-'));
  await mkdir(path.join(repo, '.agent'), { recursive: true });
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('/api/code-space/hooks', () => {
  it('lists the project hooks without running them', async () => {
    await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'run_command', command: './guard.sh' }] } }));
    const listed = await (await GET(new Request(`http://localhost/api/code-space/hooks?root=${encodeURIComponent(repo)}`))).json();
    expect(listed.hooks).toEqual([{ event: 'PreToolUse', matcher: 'run_command', command: './guard.sh' }]);
    expect(listed.trusted).toBe(false);
    expect(listed.problem).toBeNull();
  });

  it('asks for a project when none is named', async () => {
    expect((await GET(new Request('http://localhost/api/code-space/hooks'))).status).toBe(400);
  });
});
