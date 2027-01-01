import { describe, expect, it } from 'vitest';
import { decideShellCommand } from '../policy';

/**
 * A file written with `cat > a.js <<'EOF'` is text, not shell. On 2 January 2027 an unattended goal waited 10 minutes, four times in an
 * hour, because JavaScript in such a text looked like a shell function and held the word "at" or "open".
 */
const root = '/proj';
const boxed = (line: string) => decideShellCommand(line, { root, sandboxActive: true });
const open = (line: string) => decideShellCommand(line, { root, sandboxActive: false });
const JS = "// Looks at the target and can open a band.\nexport function nearest(target) {\n  return target;\n}\nconst end = /^abc$/; // don't";

describe('the text of a file being written is not judged as shell', () => {
  it.each([
    `cat > services/rubric.js << 'EOF'\n${JS}\nEOF`,
    `cat > a.js <<"EOF"\n${JS}\nEOF\nnode a.js`,
    `mkdir -p services && tee services/a.js <<'EOF'\n${JS}\nEOF`,
    `cat > a.sh <<'EOF'\nstart() {\n  echo look at this\n}\nEOF`,
  ])('allows %#, with a sandbox and without one', (line) => {
    expect(boxed(line)).toMatchObject({ verdict: 'allow' });
    expect(open(line)).toMatchObject({ verdict: 'allow' });
  });

  it('a text that only mentions an instruction file is written without a question in the sandbox, which closes that file itself', () => {
    const line = "cat > README.md <<'EOF'\nRules are in AGENTS.md\nEOF";
    expect(boxed(line).verdict).toBe('allow');
    expect(open(line).verdict).toBe('ask');
  });
});

describe('what the shell runs is still judged', () => {
  it.each([
    'f() { open -a Mail; }; f',
    'function f { osascript x.scpt; }; f',
    "bash <<'EOF'\nf() {\n  open -a Mail\n}\nf\nEOF",
    "cat <<'EOF' | sh\nf() {\n  open -a Mail\n}\nf\nEOF",
    "cat > a.js <<'EOF'\nx\nEOF\nf() { open -a Mail; }; f",
    "bash -c 'f() { open -a Mail; }; f'",
    "$'\\x6fpen' -a Mail",
  ])('asks for %s', (line) => {
    expect(boxed(line).verdict).toBe('ask');
  });

  it('refuses a fork bomb, also one spelled in escapes, and asks for a write to an instruction file', () => {
    expect(boxed(':(){ :|:& };:').verdict).toBe('deny');
    expect(boxed("cat > a <<'EOF'\nx\nEOF\n:(){ :|:& };:").verdict).toBe('deny');
    expect(boxed("cat > AGENTS.md <<'EOF'\nx\nEOF").verdict).toBe('ask');
    expect(boxed("cat > a.txt <<EOF\n$(rm -rf ~/x)\nEOF").verdict).toBe('deny');
  });
});
