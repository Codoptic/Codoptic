// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InstructionLoader } from '@/lib/code-space/runtime/instructionLoader';
import { grantWorkspaceTrust, instructionHash } from '@/lib/code-space/runtime/workspaceTrust';
import { POST } from '../route';

let root: string;
let stateDir: string;
let saved: string | undefined;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-cmd-route-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-cmd-route-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  await mkdir(path.join(root, '.codoptic', 'commands'), { recursive: true });
  await writeFile(path.join(root, '.codoptic', 'commands', 'fix.md'), '---\ndescription: Fix a bug\nargument-hint: <file>\n---\nSECRET PROMPT TEXT $ARGUMENTS');
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const call = (body: unknown) => POST(new Request('http://localhost/api/code-space/commands', { method: 'POST', body: JSON.stringify(body) }));

describe('POST /api/code-space/commands', () => {
  it('lists nothing from the repository until the workspace is trusted, and never returns prompt text', async () => {
    const before = await (await call({ rootPath: root })).json();
    expect(before.projectTrusted).toBe(false);
    expect(before.commands.filter((command: { origin: string }) => command.origin === 'project')).toEqual([]);
    await grantWorkspaceTrust(root, instructionHash(await new InstructionLoader().loadProjectInstructions(root)));
    const response = await call({ rootPath: root });
    const body = await response.json();
    expect(body.projectTrusted).toBe(true);
    expect(body.commands).toContainEqual({ name: 'fix', description: 'Fix a bug', argumentHint: '<file>', origin: 'project' });
    expect(JSON.stringify(body)).not.toContain('SECRET PROMPT TEXT');
  });

  it('rejects a bad body and a path outside the allowed roots', async () => {
    expect((await call({})).status).toBe(400);
    expect((await call({ rootPath: '/etc' })).status).toBe(400);
  });
});
