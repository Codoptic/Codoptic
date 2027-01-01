import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { folderTrustView, grantFolderTrust } from '../folderTrust';
import { projectTrustMissing } from '../../eval/runAttempt';

// V1-E7 point 2: a comparison refused for an untrusted folder can show its instruction files and trust exactly the set shown.
let state = '';
let project = '';
const previousState = process.env.CODOPTIC_STATE_DIR;
beforeAll(() => {
  state = mkdtempSync(path.join(process.cwd(), '.tmp-folder-trust-state-'));
  project = mkdtempSync(path.join(process.cwd(), '.tmp-folder-trust-project-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(project, '.codoptic', 'skills', 'note-summary'), { recursive: true });
  writeFileSync(path.join(project, '.codoptic', 'skills', 'note-summary', 'SKILL.md'), '---\nname: note-summary\ndescription: Three lines.\n---\n\nWrite three lines.\n', 'utf8');
});
afterAll(() => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  rmSync(state, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('folder trust from the comparison panel', () => {
  it('shows the instruction files with their text, untrusted, before any press', async () => {
    const view = await folderTrustView(project);
    expect(view.trusted).toBe(false);
    expect(view.files).toBeGreaterThan(0);
    const shown = view.previews.find((preview) => preview.path.endsWith('SKILL.md'));
    expect(shown?.content).toContain('Write three lines.');
    expect(view.instructionHash).toMatch(/^[a-f0-9]{64}$/);
    expect(await projectTrustMissing(project)).not.toBeNull();
  });

  it('refuses a press for a set that changed since it was shown', async () => {
    const result = await grantFolderTrust(project, '0'.repeat(64));
    expect(result).toMatchObject({ ok: false });
    expect(await projectTrustMissing(project)).not.toBeNull();
  });

  it('trusts exactly the set that was shown, and the comparison may then start', async () => {
    const view = await folderTrustView(project);
    expect(await grantFolderTrust(project, view.instructionHash)).toEqual({ ok: true });
    expect((await folderTrustView(project)).trusted).toBe(true);
    expect(await projectTrustMissing(project)).toBeNull();
  });
});
