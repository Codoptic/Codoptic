import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createImplementationContract } from '../implementationContract';
import { WorkTracker } from '../workTracker';

// The first code edit is held for declare_work, unless the person named that one small file in a short request.
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'named-edit-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// No plan and no declaration yet: the case the hold is for. A plan's requirements would count as a declaration.
const fresh = () => createImplementationContract('Change the button label', '');

describe('the first edit to a file the person named', () => {
  it('is not held when the request names the one file edited', async () => {
    const tracker = await WorkTracker.open(root, 's-named', fresh());
    expect(tracker.editHold('edit_file', ['src/button.tsx'], 'Change the button label from Save to Done in src/button.tsx')).toBeNull();
  });

  it('is not held when the request names the file by its name alone', async () => {
    const tracker = await WorkTracker.open(root, 's-name', fresh());
    expect(tracker.editHold('edit_file', ['src/button.tsx'], 'In button.tsx, change Save to Done.')).toBeNull();
  });

  it('is still held for a file the request does not name', async () => {
    const tracker = await WorkTracker.open(root, 's-unnamed', fresh());
    expect(tracker.editHold('edit_file', ['src/button.tsx'], 'Change the button label from Save to Done.')).toMatch(/declare_work/);
  });

  it('does not match a longer file name that merely contains it', async () => {
    const tracker = await WorkTracker.open(root, 's-prefix', fresh());
    expect(tracker.editHold('edit_file', ['src/button.tsx'], 'Change src/button.tsx.bak to Done.')).toBeNull();
    const other = await WorkTracker.open(root, 's-prefix2', fresh());
    expect(other.editHold('edit_file', ['src/button.tsx'], 'Change src/mybutton.tsx to Done.')).toMatch(/declare_work/);
  });

  it('is still held when more than one code file is edited', async () => {
    const tracker = await WorkTracker.open(root, 's-two', fresh());
    expect(tracker.editHold('edit_file', ['src/button.tsx', 'src/form.tsx'], 'Change src/button.tsx and src/form.tsx.')).toMatch(/declare_work/);
  });

  it('is still held for a long request, even one that names the file', async () => {
    const tracker = await WorkTracker.open(root, 's-long', fresh());
    const long = `Rework the whole checkout flow, including src/button.tsx. ${'Also tidy the copy, the layout and the tests. '.repeat(10)}`;
    expect(long.length).toBeGreaterThan(400);
    expect(tracker.editHold('edit_file', ['src/button.tsx'], long)).toMatch(/declare_work/);
  });

  it('keeps the old hold for callers that give no request, as before', async () => {
    const tracker = await WorkTracker.open(root, 's-old', fresh());
    expect(tracker.editHold('edit_file', ['src/button.tsx'])).toMatch(/declare_work/);
  });
});
