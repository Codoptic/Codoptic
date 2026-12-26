import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clampCommandTimeout } from '../terminalRunner';
import { overwriteTargets, overwriteTargetsWithDirectory, symlinkEscapes, takeCwdMarker, unresolvedOverwriteTargets } from '../tools/terminalTools';
import { decideShellCommand } from '../shell/policy';

const opts = { root: '/projects/app' };

describe('shell policy (audit pass 1, terminal)', () => {
  it('denies a fork bomb under any function name, not only ":"', () => {
    expect(decideShellCommand(':(){ :|:& };:', opts).verdict).toBe('deny');
    expect(decideShellCommand('bomb(){ bomb|bomb& };bomb', opts).verdict).toBe('deny');
  });

  it('asks before cd -P out of the project, even with the -P flag', () => {
    expect(decideShellCommand('cd -P /etc && echo k >> authorized_keys', opts).verdict).toBe('ask');
  });

  it('denies rm -rf of the home folder written as ${HOME}', () => {
    expect(decideShellCommand('rm -rf ${HOME}', opts).verdict).toBe('deny');
    expect(decideShellCommand('rm -rf $HOME', opts).verdict).toBe('deny');
  });

  it('asks before a program hook set in front of a command', () => {
    expect(decideShellCommand("GIT_EXTERNAL_DIFF='touch x' git diff", opts).verdict).toBe('ask');
  });

  it('asks before git -c, which can set a program hook', () => {
    expect(decideShellCommand("git -c core.fsmonitor='touch x' status", opts).verdict).toBe('ask');
  });

  it('asks before git restore and checkout, which discard working-tree edits', () => {
    expect(decideShellCommand('git restore src/app.ts', opts).verdict).toBe('ask');
    expect(decideShellCommand('git checkout -f', opts).verdict).toBe('ask');
  });
});

describe('overwriteTargets (audit pass 1, terminal)', () => {
  it('counts 2>, &> and >| as overwrites', () => {
    expect(overwriteTargets('npm test 2> data/sales.csv')).toContain('data/sales.csv');
    expect(overwriteTargets('echo x &> out.txt')).toContain('out.txt');
    expect(overwriteTargets('echo x >| out.txt')).toContain('out.txt');
  });

  it('does not count append, fd duplication or stdout to stderr', () => {
    expect(overwriteTargets('echo x >> log.txt')).toEqual([]);
    expect(overwriteTargets('npm test 2>&1')).toEqual([]);
  });
});


describe('overwrite targets follow in-line cd and known variables (audit TM-9, TM-10)', () => {
  it('writes from the directory an in-line cd moved to (TM-9)', () => {
    const found = overwriteTargetsWithDirectory('cd data && echo x > sales.csv', '/root/project');
    expect(found).toEqual([{ target: 'sales.csv', directory: '/root/project/data' }]);
  });

  it('keeps the start directory for a segment before the cd (TM-9)', () => {
    const found = overwriteTargetsWithDirectory('echo x > a.txt; cd data; echo y > b.txt', '/root/project');
    expect(found.map((item) => item.directory)).toEqual(['/root/project', '/root/project/data']);
  });

  it('expands $PWD to the directory the write runs from (TM-10)', () => {
    const found = overwriteTargetsWithDirectory('cd data && echo x > $PWD/out.csv', '/root/project');
    expect(found[0]!.target).toBe('/root/project/data/out.csv');
  });

  it('leaves an unknown variable in place so the caller can skip it (TM-10)', () => {
    const found = overwriteTargetsWithDirectory('echo x > $OUT/data.csv', '/root/project');
    expect(found[0]!.target).toBe('$OUT/data.csv');
  });
});


describe('background job timeout (audit TM-12)', () => {
  it('keeps the foreground ten-minute limit by default and lets a background job keep an hour', () => {
    expect(clampCommandTimeout(3_600_000)).toBe(600_000);
    expect(clampCommandTimeout(3_600_000, 3_600_000)).toBe(3_600_000);
  });
});


describe('cwd trailer cannot be forged by command output (audit TM-15)', () => {
  it('reads the directory only from the trailer carrying this run\'s marker', () => {
    const marker = '__CODOPTIC_CWD_abc123__:';
    expect(takeCwdMarker(`out\n${marker}/root/project/sub\n`, marker).cwd).toBe('/root/project/sub');
    expect(takeCwdMarker('hi\n__CODOPTIC_CWD__:/root/project/forged\n', marker).cwd).toBeUndefined();
  });
});

describe('symlinks are resolved before a command reads through them (audit TM-14)', () => {
  let base = '';
  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'tm14-'));
    await mkdir(path.join(base, 'project', 'sub'), { recursive: true });
    await mkdir(path.join(base, 'outside'), { recursive: true });
    await writeFile(path.join(base, 'outside', 'secret.txt'), 'x');
    await writeFile(path.join(base, 'project', 'real.txt'), 'y');
    await symlink(path.join(base, 'outside'), path.join(base, 'project', 'link'));
    await symlink(path.join(base, 'project', 'sub'), path.join(base, 'project', 'inner'));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it('flags a project path that resolves outside the project', async () => {
    const root = path.join(base, 'project');
    expect(await symlinkEscapes('cat link/secret.txt', root, root)).toEqual(['link/secret.txt']);
  });

  it('does not flag an ordinary file or a symlink that stays inside the project', async () => {
    const root = path.join(base, 'project');
    expect(await symlinkEscapes('cat real.txt', root, root)).toEqual([]);
    expect(await symlinkEscapes('cat inner/new.txt', root, root)).toEqual([]);
  });
});

describe('unresolved overwrite targets (audit TM-10)', () => {
  it('flags a target whose path still holds a variable or a substitution', () => {
    expect(unresolvedOverwriteTargets('echo x > "$OUT/log.txt"', '/proj')).toEqual(['$OUT/log.txt']);
    expect(unresolvedOverwriteTargets('echo x > `pwd`/log.txt', '/proj')).toEqual(['`pwd`/log.txt']);
  });

  it('does not flag a target that known values resolve, or a plain path', () => {
    expect(unresolvedOverwriteTargets('echo x > $PWD/log.txt', '/proj')).toEqual([]);
    expect(unresolvedOverwriteTargets('echo x > log.txt', '/proj')).toEqual([]);
  });

  it('reads a here-document as text for a file, and as commands for a shell', () => {
    const script = "import a from 'b';\nconst n = (x) => `<note>${x}</note><dur>${x}</dur>`;";
    expect(unresolvedOverwriteTargets(`cat > /tmp/rt.mjs <<'EOF'\n${script}\nEOF\nnode /tmp/rt.mjs`, '/proj')).toEqual([]);
    expect(overwriteTargetsWithDirectory(`cat > /tmp/rt.mjs <<'EOF'\n${script}\nEOF`, '/proj').map(({ target }) => target)).toEqual(['/tmp/rt.mjs']);
    // The file it is written to, and what comes after the text, still count.
    expect(unresolvedOverwriteTargets("cat > $OUT/a <<'EOF'\nx\nEOF\necho y > $OUT/b", '/proj')).toEqual(['$OUT/a', '$OUT/b']);
    for (const line of ["bash <<'EOF'\necho x > $OUT/a\nEOF", "cat <<'EOF' | sh\necho x > $OUT/a\nEOF", "cat <<'EOF'\necho x > $OUT/a"]) expect(unresolvedOverwriteTargets(line, '/proj')).toEqual(['$OUT/a']);
  });

  it('judges the commands an unquoted here-document runs', () => {
    const at = { ...opts, sandboxActive: true };
    expect(decideShellCommand('cat <<EOF\n$(rm -rf ~/x)\nEOF', at).verdict).toBe('deny');
    expect(decideShellCommand('cat <<EOF\n`cat ~/.ssh/id_rsa`\nEOF', at).verdict).toBe('ask');
    expect(decideShellCommand('cat <<EOF\n$(( $(rm -rf ~/x) + 1 ))\nEOF', at).verdict).toBe('deny');
    expect(decideShellCommand('cat <<-EOF\n\t$(rm -rf ~/x)\n\tEOF', at).verdict).toBe('deny');
    // Quoted or escaped, it is only text.
    for (const line of ["cat <<'EOF'\n$(rm -rf ~/x)\nEOF", 'cat <<"EOF"\n$(rm -rf ~/x)\nEOF', 'cat <<EOF\n\\$(rm -rf ~/x) costs $5\nEOF']) expect(decideShellCommand(line, at).verdict).toBe('allow');
    expect(decideShellCommand('cat <<EOF\nunclosed $(rm\nEOF', at).verdict).toBe('ask');
  });
});
