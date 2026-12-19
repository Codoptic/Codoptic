import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { artifactFileStem } from '@/lib/code-space/agent/artifacts';
import { runFolderName } from '../runFolderName';

// Audit L-05 (T-A1: artifact stems on Windows) and T-R1 (a run id of ".." must not escape its folder).

describe('artifact file stems (audit L-05, T-A1)', () => {
  it('a backslash or dot-dot in an artifact id cannot leave the artifact folder on Windows', () => {
    const stem = artifactFileStem('artifact:run-1:..\\..\\x');
    expect(stem).not.toMatch(/[\\/]/);
    const joined = path.win32.join('C:\\runs\\run1\\artifacts', `${stem}.txt`);
    expect(joined.startsWith('C:\\runs\\run1\\artifacts\\')).toBe(true);
  });

  it('keeps the normal id form unchanged', () => {
    expect(artifactFileStem('artifact:run-1:terminal_log:ab12')).toBe('artifact-run-1-terminal_log-ab12');
  });
});

describe('run folder names (audit T-R1)', () => {
  it('a run id of ".." or "." cannot name a parent or the same folder', () => {
    for (const id of ['..', '.', '../..', '...']) {
      const name = runFolderName(id);
      expect(name).not.toMatch(/^\.+$/);
      expect(name.startsWith('.')).toBe(false);
    }
  });

  it('keeps ordinary run ids as they were', () => {
    expect(runFolderName('run:proj-1:abc')).toBe('run-proj-1-abc');
  });
});
