// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveAgents } from '../../runtime/customAgents';

let project: string;
let userRoot: string;

const agentText = '---\ndescription: Reviews login forms\n---\nCheck the form.\n';

beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'cs-ordinary-project-'));
  userRoot = await mkdtemp(path.join(os.tmpdir(), 'cs-ordinary-user-'));
  await mkdir(path.join(project, '.codoptic', 'agents'), { recursive: true });
  await writeFile(path.join(project, '.codoptic', 'agents', 'reviewer.md'), agentText);
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
});

describe('ordinary situations', () => {
  it('an agent with no cases still loads, and the evals folder is not read as an agent', async () => {
    const without = await resolveAgents({ projectRoot: project, projectTrusted: true, userRoot });
    expect(without.agents.map((agent) => agent.name)).toEqual(['reviewer']);
    await mkdir(path.join(project, '.codoptic', 'evals', 'agent-reviewer'), { recursive: true });
    await writeFile(path.join(project, '.codoptic', 'evals', 'agent-reviewer', 'x.json'), '{"input":"a"}');
    const withCases = await resolveAgents({ projectRoot: project, projectTrusted: true, userRoot });
    expect(withCases.agents.map((agent) => agent.name)).toEqual(['reviewer']);
    expect(withCases.findings).toEqual(without.findings);
  });
});
