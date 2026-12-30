import { describe, expect, it } from 'vitest';
import { followFolder, startFolder, type FolderState } from '../terminalFolder';
import { isShellProcess, writesRelative } from '../terminalInput';

const root = process.cwd();
const start = (): FolderState => startFolder(root);

describe('followFolder keeps the folder a shell is in', () => {
  it('follows a literal cd, and cd - back', async () => {
    const inLib = await followFolder('cd lib', start());
    expect(inLib.folder).toBe(`${root}/lib`);
    expect((await followFolder('cd ..', inLib)).folder).toBe(root);
    expect((await followFolder('cd -', inLib)).folder).toBe(root);
  });

  it('follows a cd chained in one line, and leaves a line without a cd as it was', async () => {
    expect((await followFolder('cd lib && npm test', start())).folder).toBe(`${root}/lib`);
    const state = start();
    expect(await followFolder('npm test', state)).toBe(state);
  });

  it('marks the folder unknown for a variable, a substitution, a missing folder and a conditional cd', async () => {
    expect((await followFolder('cd $SOME_DIR', start())).folder).toBeNull();
    expect((await followFolder('cd $(pwd)/lib', start())).folder).toBeNull();
    expect((await followFolder('cd no-such-folder-here', start())).folder).toBeNull();
    expect((await followFolder('cd lib || cd src', start())).folder).toBeNull();
    expect((await followFolder('cd lib | cat', start())).folder).toBeNull();
  });

  it('follows pushd and popd through the stack', async () => {
    const pushed = await followFolder('pushd lib', start());
    expect(pushed.folder).toBe(`${root}/lib`);
    expect((await followFolder('popd', pushed)).folder).toBe(root);
    expect((await followFolder('popd', start())).folder).toBeNull();
  });
});

describe('writesRelative finds a write to a path under the shell folder', () => {
  it('counts a redirect or a writing program given a relative path', () => {
    expect(writesRelative('echo x > out.txt')).toBe(true);
    expect(writesRelative('rm -rf build')).toBe(true);
    expect(writesRelative('cp a.txt b.txt')).toBe(true);
    expect(writesRelative('sed -i s/a/b/ file.ts')).toBe(true);
  });

  it('does not count reads, builds, tests or writes to absolute and device paths', () => {
    expect(writesRelative('npm test -- src/a.test.ts')).toBe(false);
    expect(writesRelative('cat src/a.ts')).toBe(false);
    expect(writesRelative('grep rm file.txt')).toBe(false);
    expect(writesRelative('npm test 2>&1')).toBe(false);
    expect(writesRelative('npm test > /dev/null')).toBe(false);
    expect(writesRelative('echo x > /tmp/y')).toBe(false);
    expect(writesRelative('sed s/a/b/ file.ts')).toBe(false);
  });
});

describe('isShellProcess reads the foreground program', () => {
  it('treats a shell, a login shell, a shell reached through a wrapper, and an unreadable name as a shell', () => {
    for (const name of ['zsh', '-zsh', '/bin/bash', 'fish', 'sh', 'sudo', 'ssh', 'env', '', undefined]) {
      expect(isShellProcess(name)).toBe(true);
    }
  });

  it('treats other programs as not a shell', () => {
    for (const name of ['python3', 'node', 'vim', 'less', 'npm']) {
      expect(isShellProcess(name)).toBe(false);
    }
  });
});
