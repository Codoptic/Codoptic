import { describe, expect, it } from 'vitest';
import { emptyTypedInput, foldTerminalInput, type TypedInput } from '../terminalInput';

/** Feeds the input in calls, as terminal_write does, and returns every line that must be judged, in order. */
function feed(calls: string[], start: TypedInput = emptyTypedInput()) {
  let state = start;
  const lines: Array<{ text: string; known: boolean }> = [];
  for (const data of calls) {
    const folded = foldTerminalInput(state, data);
    lines.push(...folded.completed);
    state = folded.state;
  }
  return { lines, last: lines.at(-1), state };
}

describe('foldTerminalInput: a command typed in pieces is judged whole', () => {
  it('joins text sent in two calls with no newline between them', () => {
    expect(feed(['r', 'm -rf ~/x\n']).last!.text).toBe('rm -rf ~/x');
  });

  it('keeps a line open across a trailing backslash', () => {
    expect(feed(['rm \\\n', '-rf ~/x\n']).last!.text).toBe('rm -rf ~/x');
  });

  it('keeps a line open while a quote is unclosed', () => {
    expect(feed(['echo "a\n', 'b"\n']).last!.text).toBe('echo "a\nb"');
  });

  it('keeps a line open after a pipe or && that is still waiting for its next part', () => {
    expect(feed(['cat x |\n', 'sh\n']).last!.text).toBe('cat x |\nsh');
    expect(feed(['ls &&\n', 'pwd\n']).last!.text).toBe('ls &&\npwd');
  });

  it('keeps a heredoc open until its terminator, then judges the command and its body together', () => {
    const { last } = feed(['cat > a.sh <<EOF\n', 'rm -rf ~/x\n', 'EOF\n']);
    expect(last!.text).toContain('cat > a.sh <<EOF');
    expect(last!.text).toContain('rm -rf ~/x');
  });

  it('does not judge a line before its newline arrives', () => {
    expect(feed(['rm -rf ~/x']).lines).toEqual([]);
  });

  it('judges every completed line of one paste, in order', () => {
    expect(feed(['ls\ncd src\nrm x\r']).lines.map((line) => line.text)).toEqual(['ls', 'cd src', 'rm x']);
  });
});

describe('foldTerminalInput: editing keys', () => {
  it('backspace removes the character before the cursor', () => {
    expect(feed(['rmx\x7f -rf\n']).last!.text).toBe('rm -rf');
  });

  it('Ctrl-U clears the line typed so far, so the text before it is not judged', () => {
    expect(feed(['rm -rf ~\x15ls\n']).last!.text).toBe('ls');
  });

  it('Ctrl-C discards the line', () => {
    expect(feed(['rm -rf ~\x03ls\n']).last!.text).toBe('ls');
  });

  it('Ctrl-W leaves the line unknown, so it is not taken to be safe', () => {
    expect(feed(['rm -rf ~/x\x17\n']).last!.known).toBe(false);
  });

  it('history recall (an escape sequence) leaves the line unknown', () => {
    expect(feed(['\x1b[A\n']).last!.known).toBe(false);
  });

  it('a plain line is known', () => {
    expect(feed(['ls -la\n']).last!.known).toBe(true);
  });

  it('Ctrl-D on an empty line is end-of-file, not a command', () => {
    expect(feed(['\x04']).lines).toEqual([]);
  });
});
