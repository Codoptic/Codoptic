// @vitest-environment node
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '../route';
import { POST } from '../decision/route';

let root: string;
let state: string;
const before = process.env.CODOPTIC_TRUST_FILE;
const exists = (target: string) => stat(target).then(() => true, () => false);

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-skills-route-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'skills-route-state-'));
  process.env.CODOPTIC_TRUST_FILE = path.join(state, 'trust.json');
  await mkdir(path.join(root, '.codoptic/skills/_pending/deploy'), { recursive: true });
  await writeFile(path.join(root, '.codoptic/skills/_pending/deploy/SKILL.md'), '---\nname: deploy\ndescription: Use when deploying\n---\nSteps.\n');
});
afterEach(async () => {
  if (before === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = before;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

const decide = (body: unknown) => POST(new Request('http://localhost/api/code-space/skills/pending/decision', { method: 'POST', body: JSON.stringify(body) }));

describe('pending skills routes', () => {
  it('lists what waits, with its text', async () => {
    const response = await GET(new Request(`http://localhost/api/code-space/skills/pending?rootPath=${encodeURIComponent(root)}`));
    const json = (await response.json()) as { skills: Array<{ name: string; content: string }> };
    expect(json.skills.map((skill) => skill.name)).toEqual(['deploy']);
    expect(json.skills[0]!.content).toContain('Steps.');
  });

  it('approves one skill into the live folder', async () => {
    const response = await decide({ rootPath: root, name: 'deploy', decision: 'approve' });
    expect(response.status).toBe(200);
    expect(await exists(path.join(root, '.codoptic/skills/deploy/SKILL.md'))).toBe(true);
  });

  it('rejects one skill by removing it', async () => {
    expect((await decide({ rootPath: root, name: 'deploy', decision: 'reject' })).status).toBe(200);
    expect(await exists(path.join(root, '.codoptic/skills/_pending/deploy'))).toBe(false);
  });

  it('answers 409 with the reason when the skill cannot be approved, and 400 for a bad body', async () => {
    const missing = await decide({ rootPath: root, name: 'nothing', decision: 'approve' });
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: string }).error).toMatch(/nothing/);
    expect((await decide({ rootPath: root, name: 'deploy', decision: 'maybe' })).status).toBe(400);
  });
});
