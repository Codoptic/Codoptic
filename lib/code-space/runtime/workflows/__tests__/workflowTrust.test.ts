// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InstructionLoader } from '../../instructionLoader';
import { fileDigest, grantWorkspaceTrust, instructionHash, type TrustableFile } from '../../workspaceTrust';
import { BUILTIN_WORKFLOWS } from '../builtinWorkflows';
import { saveWorkflowFile } from '../workflowFiles';
import { writeWorkflowKeepingTrust } from '../workflowTrust';

let root: string;
let store: string;
let savedTrust: string | undefined;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-trust-'));
  store = await mkdtemp(path.join(os.tmpdir(), 'codoptic-wf-trust-store-'));
  savedTrust = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(store, 'trust.json');
  await writeFile(path.join(root, 'AGENTS.md'), 'Use two spaces.\n', 'utf8');
});
afterEach(async () => {
  if (savedTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = savedTrust;
  await rm(root, { recursive: true, force: true });
  await rm(store, { recursive: true, force: true });
});

/** Approves the project's current instruction set, as the person's own trust grant does. */
async function approve() {
  const loaded = (await new InstructionLoader().loadProjectInstructions(root)) as Array<TrustableFile>;
  await grantWorkspaceTrust(root, instructionHash(loaded), Object.fromEntries(loaded.map((item) => [item.path, fileDigest(item)])));
}

const trusted = async () => {
  const loaded = await new InstructionLoader().loadProjectInstructions(root);
  return loaded.length > 0 && loaded.every((item) => item.trusted === true);
};

const workflowText = BUILTIN_WORKFLOWS['research-question']!;
const save = () => writeWorkflowKeepingTrust(root, () => saveWorkflowFile(root, 'research-question', workflowText));

describe('saving a workflow keeps the project trusted', () => {
  it('keeps trust when the project was trusted and the only change is the workflow file', async () => {
    await approve();
    expect(await trusted()).toBe(true);
    const result = await save();
    expect(result.ok).toBe(true);
    expect(await readFile(path.join(root, '.codoptic', 'workflows', 'research-question.md'), 'utf8')).toBe(workflowText);
    expect(await trusted()).toBe(true);
  });

  it('asks again when the save comes with any other change to the instructions', async () => {
    await approve();
    const result = await writeWorkflowKeepingTrust(root, async () => {
      await writeFile(path.join(root, 'AGENTS.md'), 'Use four spaces.\n', 'utf8');
      return saveWorkflowFile(root, 'research-question', workflowText);
    });
    expect(result.ok).toBe(true);
    expect(await trusted()).toBe(false);
  });

  it('does not grant trust to a project that was not trusted before the save', async () => {
    expect(await trusted()).toBe(false);
    const result = await save();
    expect(result.ok).toBe(true);
    expect(await trusted()).toBe(false);
  });
});
