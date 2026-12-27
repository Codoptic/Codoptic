import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { guardPath, resolveBrowsePath } from '../pathGuard';

describe('guardPath', () => {
  it('rejects root', () => {
    expect(guardPath('/').ok).toBe(false);
  });
  it('rejects /etc', () => {
    expect(guardPath('/etc/passwd').ok).toBe(false);
  });
  it('rejects ~/.ssh', () => {
    expect(guardPath('~/.ssh').ok).toBe(false);
  });
  it("refuses Codoptic's own folder, and a folder inside it, as a project (audit F-16)", () => {
    expect(guardPath(path.join(os.homedir(), '.codoptic')).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), '.codoptic', 'alerts')).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), 'projects', 'app', '.codoptic')).ok).toBe(true);
    // A run's isolated copy lives under the state folder, and must still be usable.
    expect(guardPath(path.join(os.homedir(), '.codoptic', 'projects', 'app-1234', 'worktrees', 'w1')).ok).toBe(true);
  });
  it('refuses credential folders and ~/Library whatever the capitals (macOS file systems ignore case)', () => {
    expect(guardPath(path.join(os.homedir(), '.Aws')).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), '.SSH')).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), 'projects', 'app', '.Gnupg')).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), 'library', 'Keychains')).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), 'LIBRARY', 'Keychains')).ok).toBe(false);
    // Same name in a decomposed Unicode form still matches, as the file system sees it.
    expect(guardPath(path.join(os.homedir(), 'projects', 'app', '.ssh'.normalize('NFD'))).ok).toBe(false);
    expect(guardPath(path.join(os.homedir(), 'projects', 'app')).ok).toBe(true);
  });
  it('accepts a reasonable user path', () => {
    const r = guardPath('/Users/test/projects/foo');
    expect(r.ok).toBe(true);
    expect(r.resolved).toBe('/Users/test/projects/foo');
  });
  it('expands ~ home', () => {
    const r = guardPath('~/projects/foo');
    expect(r.ok).toBe(true);
  });

  it('treats a trailing ~ as a sibling prefix search', () => {
    const r = resolveBrowsePath('/Users/test/projects/Back~');
    expect(r.ok).toBe(true);
    expect(r.resolved).toBe('/Users/test/projects/Back');
    expect(r.browseRoot).toBe('/Users/test/projects');
    expect(r.prefix).toBe('Back');
  });

  it('keeps exact paths as exact browse roots', () => {
    const r = resolveBrowsePath('/Users/test/projects/foo');
    expect(r.ok).toBe(true);
    expect(r.resolved).toBe('/Users/test/projects/foo');
    expect(r.browseRoot).toBe('/Users/test/projects/foo');
    expect(r.prefix).toBeNull();
  });

  describe('broad roots and credential folders', () => {
    const saved = process.env.CODOPTIC_WORKSPACE_ROOTS;
    afterEach(() => {
      if (saved === undefined) delete process.env.CODOPTIC_WORKSPACE_ROOTS;
      else process.env.CODOPTIC_WORKSPACE_ROOTS = saved;
    });

    it('refuses the home directory and any folder above it as a project root', () => {
      expect(guardPath(os.homedir()).ok).toBe(false);
      expect(guardPath(path.dirname(os.homedir())).ok).toBe(false);
    });

    it('still lets the folder browser list the home directory', () => {
      expect(resolveBrowsePath(os.homedir()).ok).toBe(true);
    });

    it('accepts a project below home and refuses credential folders below it', () => {
      expect(guardPath(path.join(os.homedir(), 'projects', 'app')).ok).toBe(true);
      expect(guardPath(path.join(os.homedir(), '.kube')).ok).toBe(false);
      expect(guardPath(path.join(os.homedir(), '.docker', 'config')).ok).toBe(false);
    });

    it('enforces CODOPTIC_WORKSPACE_ROOTS when set', () => {
      process.env.CODOPTIC_WORKSPACE_ROOTS = path.join(os.homedir(), 'work');
      expect(guardPath(path.join(os.homedir(), 'work', 'a')).ok).toBe(true);
      expect(guardPath(path.join(os.homedir(), 'other', 'a')).ok).toBe(false);
    });
  });
});
